import assert from "node:assert/strict";
import { launchCdpPage, type CdpPage } from "./ui-browser-cdp.test.ts";

interface BoxRect {
  readonly top: number;
  readonly bottom: number;
  readonly clientH: number;
  readonly scrollH: number;
  readonly scrollTop: number;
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

export const SIDEBAR_EXTRA_PLUGINS = [
  "repository",
  "directory",
  "file",
  "module",
  "symbol",
  "database",
  "table",
] as const;

const VIEWPORTS: readonly (readonly [number, number, "light" | "dark"])[] = [
  [1284, 754, "light"],
  [1284, 540, "dark"],
  [412, 520, "light"],
  [390, 520, "dark"],
  [390, 844, "light"],
];

const SNAPSHOT_JS = `(() => {
  const box = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return {
      top: r.top,
      bottom: r.bottom,
      clientH: el.clientHeight,
      scrollH: el.scrollHeight,
      scrollTop: el.scrollTop,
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

const SETTLE_RAF_JS = `new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`;

function assertNoDoubleScroll(snap: SidebarSnapshot, label: string): void {
  assert.equal(snap.nav.overflowY, "hidden", `${label}: nav overflowY`);
  assert.ok(snap.nav.scrollH <= snap.nav.clientH + 1, `${label}: nav scrolls`);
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

function assertPinnedAccessible(snap: SidebarSnapshot, label: string, phase: string): void {
  for (const item of snap.pinned) {
    assert.ok(item.top >= 0 && item.bottom <= snap.viewportH + 1, `${label} (${phase}): ${item.href} out of viewport`);
    assert.ok(item.hitOk, `${label} (${phase}): ${item.href} obstructed`);
  }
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
  }
  assertPinnedAccessible(after, label, "after");
}

function assertLastMidVisible(after: SidebarSnapshot, label: string): void {
  assert.ok(
    after.midGrp.scrollTop + after.midGrp.clientH >= after.midGrp.scrollH - 2,
    `${label}: middle did not reach scroll end (${String(after.midGrp.scrollTop)}+${String(after.midGrp.clientH)}<${String(after.midGrp.scrollH)})`,
  );
  assert.ok(after.lastMid, `${label}: missing last middle link`);
  assert.ok(after.lastMid.bottom <= after.midGrp.bottom + 1.5, `${label}: last item clipped below middle`);
  assert.ok(after.lastMid.top >= after.midGrp.top - 1.5, `${label}: last item scrolled above middle`);
  assert.ok(after.lastMid.hitOk, `${label}: last item obstructed`);
}

async function prepareViewport(page: CdpPage, width: number, height: number, theme: "light" | "dark"): Promise<void> {
  await page.setViewport(width, height);
  await page.evalJs(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}`);
  const rootSel = width < 768 ? ".sheet-drawer" : "aside#app-nav";
  if (width < 768) {
    const isOpen = await page.evalJs<boolean>(`Boolean(document.querySelector(".sheet-drawer .nav-scroll-groups"))`);
    if (!isOpen) await page.evalJs(`document.querySelector("[data-testid=phone-menu]").click()`);
    await page.waitFor(
      `(() => {
        const d = document.querySelector(".sheet-drawer");
        return Boolean(d && getComputedStyle(d).transform === "none" && d.getAnimations().every((a) => a.playState !== "running"));
      })()`,
    );
  }
  await page.waitFor(`Boolean(document.querySelector("${rootSel} .nav-scroll-groups a.nav-link"))`);
  await page.evalJs(
    `(() => { const m = document.querySelector("${rootSel} .nav-scroll-groups"); if (m) m.scrollTop = 0; })()`,
  );
  await page.evalJs(SETTLE_RAF_JS);
}

async function verifyViewport(
  page: CdpPage,
  width: number,
  height: number,
  lang: "ru" | "en",
  theme: "light" | "dark",
  expectedPinned: readonly string[],
  mode: string,
): Promise<void> {
  const label = `${mode}/${String(width)}x${String(height)}/${lang}/${theme}`;
  await prepareViewport(page, width, height, theme);
  const before = await page.evalJs<SidebarSnapshot>(SNAPSHOT_JS);
  assertNoDoubleScroll(before, label);
  assertZonesStacked(before, label);
  assert.deepEqual(
    before.pinned.map((p) => p.href),
    [...expectedPinned],
    `${label}: expected pinned links`,
  );
  assertPinnedAccessible(before, label, "before");
  assert.ok(
    before.midGrp.scrollH > before.midGrp.clientH,
    `${label}: middle did not overflow (${String(before.midGrp.scrollH)}<=${String(before.midGrp.clientH)})`,
  );
  const scrollTop = await page.evalJs<number>(SCROLL_MID_TO_BOTTOM_JS);
  assert.ok(scrollTop > 0, `${label}: middle scrollTop stayed 0`);
  await page.evalJs(SETTLE_RAF_JS);
  const after = await page.evalJs<SidebarSnapshot>(SNAPSHOT_JS);
  assertNoDoubleScroll(after, `${label} (after)`);
  assertPinnedUnchanged(before, after, label);
  assertLastMidVisible(after, label);
}

export async function runSidebarScrollMatrix(
  url: string,
  expectedPinned: readonly string[],
  mode: string,
): Promise<void> {
  const page = await launchCdpPage();
  try {
    await page.navigate(url);
    await page.waitFor(`Boolean(document.querySelector(".ui-sidebar"))`);
    for (const lang of ["ru", "en"] as const) {
      await page.evalJs(`localStorage.setItem("madarch.language", ${JSON.stringify(lang)})`);
      await page.navigate(url);
      await page.waitFor(`Boolean(document.querySelector(".nav-scroll-groups a.nav-link"))`);
      await page.evalJs(SETTLE_RAF_JS);
      for (const [width, height, theme] of VIEWPORTS) {
        await verifyViewport(page, width, height, lang, theme, expectedPinned, mode);
      }
    }
  } finally {
    await page.close();
  }
}
