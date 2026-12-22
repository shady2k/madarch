import assert from "node:assert/strict";
import { test } from "node:test";
import { launchCdpPage, startMemoryWebServer, type CdpPage } from "./ui-browser-cdp.test.ts";

interface BoxRect {
  readonly top: number;
  readonly bottom: number;
  readonly height: number;
  readonly clientH: number;
  readonly scrollH: number;
  readonly overflowY: string;
}

interface LinkRect {
  readonly href: string;
  readonly top: number;
  readonly bottom: number;
  readonly hitOk: boolean;
}

interface SidebarSnapshot {
  readonly viewportH: number;
  readonly nav: BoxRect;
  readonly sheetBody: BoxRect | null;
  readonly topGrp: BoxRect;
  readonly midGrp: BoxRect;
  readonly botGrp: BoxRect;
  readonly pinned: readonly LinkRect[];
  readonly lastMid: LinkRect | null;
}

const SNAPSHOT_JS = `(() => {
  const box = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return {
      top: r.top,
      bottom: r.bottom,
      height: r.height,
      clientH: el.clientHeight,
      scrollH: el.scrollHeight,
      overflowY: getComputedStyle(el).overflowY,
    };
  };
  const linkInfo = (a) => {
    const r = a.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return { href: a.getAttribute("href") || "", top: r.top, bottom: r.bottom, hitOk: Boolean(hit && a.contains(hit)) };
  };
  const isMob = window.innerWidth < 768;
  const root = isMob ? document.querySelector(".sheet-drawer") : document.querySelector("aside#app-nav");
  const sb = root?.querySelector(".ui-sidebar");
  const nav = sb?.closest("nav");
  const mid = sb?.querySelector(".nav-scroll-groups");
  const topLinks = [...(sb?.querySelectorAll(".nav-top-group a") ?? [])].map(linkInfo);
  const botLinks = [...(sb?.querySelectorAll(".nav-bottom-group a") ?? [])].map(linkInfo);
  const midLinks = [...(mid?.querySelectorAll("a.nav-link") ?? [])].map(linkInfo);
  return {
    viewportH: window.innerHeight,
    nav: box(nav),
    sheetBody: isMob ? box(nav?.parentElement) : null,
    topGrp: box(sb?.querySelector(".nav-top-group")),
    midGrp: box(mid),
    botGrp: box(sb?.querySelector(".nav-bottom-group")),
    pinned: [...topLinks, ...botLinks],
    lastMid: midLinks.at(-1) ?? null,
  };
})()`;

const SCROLL_MID_TO_BOTTOM_JS = `(() => {
  const isMob = window.innerWidth < 768;
  const root = isMob ? document.querySelector(".sheet-drawer") : document.querySelector("aside#app-nav");
  const mid = root?.querySelector(".nav-scroll-groups");
  if (!mid) throw new Error("missing .nav-scroll-groups");
  mid.scrollTop = mid.scrollHeight;
  return mid.scrollTop;
})()`;

function assertNoDoubleScroll(snap: SidebarSnapshot, label: string): void {
  assert.equal(snap.nav.overflowY, "hidden", `${label}: nav overflowY`);
  assert.ok(
    snap.nav.scrollH <= snap.nav.clientH + 1,
    `${label}: nav scrolls (${String(snap.nav.scrollH)}>${String(snap.nav.clientH)})`,
  );
  if (snap.sheetBody) {
    assert.equal(snap.sheetBody.overflowY, "hidden", `${label}: sheetBody overflowY`);
    assert.ok(snap.sheetBody.scrollH <= snap.sheetBody.clientH + 1, `${label}: sheetBody scrolls`);
  }
}

function assertZonesStacked(snap: SidebarSnapshot, label: string): void {
  assert.ok(snap.topGrp.top >= 0, `${label}: top zone clipped above viewport`);
  assert.ok(snap.topGrp.bottom <= snap.midGrp.top + 1, `${label}: top overlaps middle`);
  assert.ok(snap.midGrp.bottom <= snap.botGrp.top + 1, `${label}: middle overlaps bottom`);
  assert.ok(snap.botGrp.bottom <= snap.viewportH + 1, `${label}: bottom clipped below viewport`);
}

function assertPinnedUnchanged(before: SidebarSnapshot, after: SidebarSnapshot, label: string): void {
  assert.equal(after.pinned.length, before.pinned.length, `${label}: pinned count changed`);
  for (const [idx, prev] of before.pinned.entries()) {
    const next = after.pinned[idx];
    assert.ok(next && next.href === prev.href, `${label}: pinned order mismatch`);
    assert.ok(
      Math.abs(next.top - prev.top) <= 0.5,
      `${label}: ${prev.href} top moved ${String(prev.top)}->${String(next.top)}`,
    );
    assert.ok(
      Math.abs(next.bottom - prev.bottom) <= 0.5,
      `${label}: ${prev.href} bottom moved ${String(prev.bottom)}->${String(next.bottom)}`,
    );
    assert.ok(next.top >= 0 && next.bottom <= after.viewportH + 1, `${label}: ${prev.href} out of viewport`);
    assert.ok(next.hitOk, `${label}: ${prev.href} obstructed`);
  }
}

async function prepareViewport(page: CdpPage, width: number, height: number, theme: "light" | "dark"): Promise<void> {
  await page.setViewport(width, height);
  await page.evalJs(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}`);
  const rootSel = width < 768 ? ".sheet-drawer" : "aside#app-nav";
  if (width < 768) {
    const isOpen = await page.evalJs<boolean>(`Boolean(document.querySelector(".sheet-drawer .nav-scroll-groups"))`);
    if (!isOpen) await page.evalJs(`document.querySelector("[data-testid=phone-menu]").click()`);
  }
  await page.waitFor(`Boolean(document.querySelector("${rootSel} .nav-scroll-groups a.nav-link"))`);
  await page.evalJs(
    `(() => { const m = document.querySelector("${rootSel} .nav-scroll-groups"); if (m) m.scrollTop = 0; })()`,
  );
  await new Promise((r) => setTimeout(r, 150));
}

async function verifyViewport(
  page: CdpPage,
  width: number,
  height: number,
  lang: "ru" | "en",
  theme: "light" | "dark",
  expectScroll: boolean,
): Promise<void> {
  const label = `${String(width)}x${String(height)}/${lang}/${theme}`;
  await prepareViewport(page, width, height, theme);

  const before = await page.evalJs<SidebarSnapshot>(SNAPSHOT_JS);
  assertNoDoubleScroll(before, label);
  assertZonesStacked(before, label);
  assert.deepEqual(
    before.pinned.map((p) => p.href),
    ["#", "#catalog", "#glossary", "#events", "#settings"],
    `${label}: expected pinned links`,
  );
  if (expectScroll) {
    assert.ok(before.midGrp.scrollH > before.midGrp.clientH, `${label}: middle did not overflow`);
    const scrollTop = await page.evalJs<number>(SCROLL_MID_TO_BOTTOM_JS);
    assert.ok(scrollTop > 0, `${label}: middle scrollTop stayed 0`);
    await new Promise((r) => setTimeout(r, 80));
    const after = await page.evalJs<SidebarSnapshot>(SNAPSHOT_JS);
    assertPinnedUnchanged(before, after, label);
    assert.ok(after.lastMid, `${label}: missing last middle link`);
    assert.ok(after.lastMid.bottom <= after.midGrp.bottom + 1.5, `${label}: last item not scrolled into view`);
    assert.ok(after.lastMid.top >= after.midGrp.top - 1.5, `${label}: last item scrolled above middle`);
  }
}

void test(
  "browser regression: sidebar pins top/bottom zones and scrolls only middle across desktop, mobile, and low viewports",
  { timeout: 60_000 },
  async () => {
    const server = await startMemoryWebServer();
    const page = await launchCdpPage();
    try {
      await server.invoke("workspace.create", { name: "Menu Scroll", template: "product-management", language: "ru" });
      await page.navigate(server.url);
      await page.waitFor(`Boolean(document.querySelector(".ui-sidebar"))`);
      for (const lang of ["ru", "en"] as const) {
        await page.evalJs(`localStorage.setItem("madarch.language", ${JSON.stringify(lang)})`);
        await page.navigate(server.url);
        await page.waitFor(`Boolean(document.querySelector(".nav-scroll-groups a.nav-link"))`);
        await new Promise((r) => setTimeout(r, 150));
        await verifyViewport(page, 1284, 754, lang, "light", true);
        await verifyViewport(page, 1284, 540, lang, "dark", true);
        await verifyViewport(page, 412, 520, lang, "light", true);
        await verifyViewport(page, 390, 520, lang, "dark", true);
        await verifyViewport(page, 390, 844, lang, "light", false);
      }
    } finally {
      await page.close();
      await server.stop();
    }
  },
);
