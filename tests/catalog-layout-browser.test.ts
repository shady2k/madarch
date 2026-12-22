import assert from "node:assert/strict";
import { test } from "node:test";
import { launchCdpPage, startMemoryWebServer, type CdpPage } from "./ui-browser-cdp.test.ts";

function rgbLuminance(rgb: string): number {
  const match = /rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)/.exec(rgb);
  assert.ok(match, `expected rgb() color, got "${rgb}"`);
  const lin = [Number(match[1]), Number(match[2]), Number(match[3])].map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * (lin[0] ?? 0) + 0.7152 * (lin[1] ?? 0) + 0.0722 * (lin[2] ?? 0);
}

function contrastRatio(a: string, b: string): number {
  const [l1, l2] = [rgbLuminance(a), rgbLuminance(b)].sort((x, y) => y - x);
  return ((l1 ?? 0) + 0.05) / ((l2 ?? 0) + 0.05);
}

async function measureActionLinkContrast(page: CdpPage, theme: "light" | "dark"): Promise<number> {
  const res = await page.evalJs<{ color: string; bg: string; href: string; cls: string }>(`(() => {
    document.documentElement.dataset.theme = ${JSON.stringify(theme)};
    const link = document.querySelector("[role='dialog'] .cat-preview a.ui-button[href]");
    if (!link) throw new Error("catalog action link button not found in sheet");
    const s = getComputedStyle(link);
    return { color: s.color, bg: s.backgroundColor, href: link.getAttribute("href") || "", cls: link.className };
  })()`);
  assert.ok(res.href.startsWith("#"), `expected hash href, got "${res.href}"`);
  assert.ok(res.cls.includes("focus-visible:ring-2"), "action link must inherit ui.button focus-visible ring");
  return contrastRatio(res.color, res.bg);
}

async function clickCenter(page: CdpPage, selectorJs: string): Promise<void> {
  const pt = await page.evalJs<{ x: number; y: number } | null>(`(async () => {
    const el = ${selectorJs};
    if (!el) return null;
    if (!el.closest("[role='dialog']")) el.scrollIntoView({ block: "center" });
    const anims = [...el.getAnimations(), ...(el.closest("[role='dialog']")?.getAnimations() ?? [])];
    await Promise.all(anims.map((a) => a.finished.catch(() => {})));
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 ? { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } : null;
  })()`);
  assert.ok(pt, `clickable element not found: ${selectorJs}`);
  await page.clickPoint(pt.x, pt.y);
}

async function assertFocusReturned(page: CdpPage, label: string): Promise<void> {
  await page.waitFor(
    `document.activeElement === document.querySelector("[data-testid='catalog-row-requirement'] button")`,
    3_000,
  );
  const focused = await page.evalJs<boolean>(
    `document.activeElement === document.querySelector("[data-testid='catalog-row-requirement'] button")`,
  );
  assert.equal(focused, true, `expected focus to return to About type button after ${label}`);
}

const DESKTOP_LAYOUT_JS = `(() => {
  const toggle = document.querySelector("main#workspace [data-testid='catalog-area-toggle']");
  const search = document.querySelector("main#workspace input[type='search']");
  const menu = document.querySelector("main#workspace [data-testid='catalog-area-menu']");
  const areaBtn = document.querySelector("main#workspace [data-testid='catalog-area-requirements'] button");
  if (!toggle || !search || !menu || !areaBtn) throw new Error("catalog toolbar or area row missing");
  const tr = toggle.getBoundingClientRect();
  const sr = search.getBoundingClientRect();
  const br = areaBtn.getBoundingClientRect();
  const kids = [...areaBtn.children].map((el) => el.getBoundingClientRect());
  const ys = kids.map((r) => r.top + r.height / 2);
  return {
    toggleW: tr.width,
    sameBarRow: Math.abs(tr.top + tr.height / 2 - (sr.top + sr.height / 2)) <= 4,
    menuDisplay: getComputedStyle(menu).display,
    alignedLeft: Math.abs(areaBtn.parentElement.getBoundingClientRect().left - sr.left) <= 2,
    btnH: Math.round(br.height),
    sameAreaRow: kids.length === 4 && Math.max(...ys) - Math.min(...ys) <= 4,
    ordered: kids.length === 4 && kids[0].left < kids[1].left && kids[1].left < kids[3].left && kids[3].left < kids[2].left,
  };
})()`;

async function assertToolbarAndSingleLine(page: CdpPage, label: string): Promise<void> {
  const layout = await page.evalJs<{
    toggleW: number;
    sameBarRow: boolean;
    menuDisplay: string;
    alignedLeft: boolean;
    btnH: number;
    sameAreaRow: boolean;
    ordered: boolean;
  }>(DESKTOP_LAYOUT_JS);
  assert.ok(layout.toggleW > 0 && layout.sameBarRow, `${label}: area toggle must be visible next to search`);
  assert.equal(layout.menuDisplay, "none", `${label}: area menu must start collapsed`);
  assert.equal(layout.alignedLeft, true, `${label}: catalog list must not be pushed right by a left column`);
  assert.ok(layout.sameAreaRow && layout.ordered, `${label}: collapsed area must render in one ordered row`);
  assert.ok(layout.btnH <= 60, `${label}: collapsed area height too tall: ${String(layout.btnH)}`);
}

async function verifyFilterPersistence(page: CdpPage, url: string): Promise<void> {
  await clickCenter(page, `document.querySelector("main#workspace [data-testid='catalog-area-toggle']")`);
  await page.waitFor(
    `getComputedStyle(document.querySelector("[data-testid='catalog-area-menu']")).display === "grid"`,
  );
  await clickCenter(
    page,
    `[...document.querySelectorAll("[data-testid='catalog-area-menu'] button")].find((b) => b.textContent.startsWith("Tasks"))`,
  );
  await page.waitFor(`Boolean(document.querySelector("[data-testid='catalog-row-task']"))`);
  const areaHash = await page.evalJs<string>(`location.hash`);
  assert.ok(areaHash.includes("area=tasks"), `expected area hash, got "${areaHash}"`);
  await page.navigate("about:blank");
  await page.navigate(`${url}/#catalog`);
  await page.waitFor(`Boolean(document.querySelector("[data-testid='catalog-row-task']"))`);
  assert.equal(
    await page.evalJs<string>(`getComputedStyle(document.querySelector("[data-testid='catalog-area-menu']")).display`),
    "none",
  );
  await page.evalJs(`sessionStorage.clear();`);
}

async function assertDesktopSheet(page: CdpPage): Promise<void> {
  await page.setViewport(1284, 900);
  await page.waitFor(
    `(() => {
      const sheet = document.querySelector("[role='dialog']");
      return Boolean(
        sheet &&
          getComputedStyle(sheet).transform === "none" &&
          sheet.getAnimations().every((a) => a.playState !== "running"),
      );
    })()`,
  );
  const layout = await page.evalJs<{ width: number; fontSize: string; font: string }>(`(() => {
    const sheet = document.querySelector("[role='dialog']");
    const title = getComputedStyle(sheet.querySelector("h2"));
    return { width: sheet.getBoundingClientRect().width, fontSize: title.fontSize, font: title.fontFamily };
  })()`);
  assert.ok(Math.abs(layout.width - 420) <= 0.5, `expected desktop sheet width ~420px, got ${String(layout.width)}`);
  assert.equal(layout.fontSize, "21px");
  assert.match(layout.font, /Source Serif/i);
}

async function verifyDesktopCatalog(page: CdpPage, url: string): Promise<void> {
  await page.setViewport(1440, 900);
  await page.navigate(`${url}/#catalog`);
  await page.waitFor(
    `Boolean(document.querySelector("main#workspace [data-testid='catalog-area-requirements'] button"))`,
  );
  assert.equal(await page.evalJs<boolean>(`Boolean(document.querySelector(".cat-preview"))`), false);
  const headerH = await page.evalJs<number>(
    `Math.round(document.querySelector("header.shell-toolbar").getBoundingClientRect().height)`,
  );
  assert.equal(headerH, 56);
  assert.equal(await page.evalJs(`getComputedStyle(document.querySelector(".cat-page header")).marginBottom`), "0px");
  await assertToolbarAndSingleLine(page, "1440px");
  await page.setViewport(1284, 800);
  await assertToolbarAndSingleLine(page, "1284px");
  await page.setViewport(1440, 900);
  const areaText = await page.evalJs<string>(
    `document.querySelector("main#workspace [data-testid='catalog-area-requirements'] button")?.textContent || ""`,
  );
  assert.match(areaText, /·/);
  await clickCenter(page, `document.querySelector("main#workspace [data-testid='catalog-area-requirements'] button")`);
  await page.waitFor(`Boolean(document.querySelector("[data-testid='catalog-row-requirement']"))`);
  await clickCenter(page, `document.querySelector("[data-testid='catalog-row-requirement'] button")`);
  await page.waitFor(`Boolean(document.querySelector("[role='dialog'] .cat-preview a.ui-button[href]"))`);
  await assertDesktopSheet(page);
  assert.ok((await measureActionLinkContrast(page, "light")) >= 15, "light theme action link contrast < 15:1");
  assert.ok((await measureActionLinkContrast(page, "dark")) >= 15, "dark theme action link contrast < 15:1");
  await clickCenter(page, `document.querySelector("[role='dialog'] button[aria-label]")`);
  await page.waitFor(`!document.querySelector("[role='dialog']")`);
  await assertFocusReturned(page, "desktop Close click");
  await clickCenter(page, `document.querySelector("[data-testid='catalog-row-requirement'] button")`);
  await page.waitFor(`Boolean(document.querySelector("[role='dialog'] .cat-preview"))`);
  await page.evalJs(
    `document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, bubbles: true, cancelable: true }))`,
  );
  await page.waitFor(`!document.querySelector("[role='dialog']")`);
  await assertFocusReturned(page, "desktop Escape");
  await verifyFilterPersistence(page, url);
}

async function assertMobileToggle(page: CdpPage): Promise<void> {
  const m = await page.evalJs<{ w: number; d: string }>(`({
    w: Math.round(document.querySelector("[data-testid='catalog-area-toggle']")?.getBoundingClientRect().width || 0),
    d: getComputedStyle(document.querySelector("[data-testid='catalog-area-menu']")).display,
  })`);
  assert.ok(m.w > 0 && m.w < 260, `unexpected mobile toggle width: ${String(m.w)}`);
  assert.equal(m.d, "none", "mobile area menu must start collapsed");
}

async function verifyMobileCatalog(page: CdpPage, url: string): Promise<void> {
  await page.navigate("about:blank");
  await page.setViewport(390, 844);
  await page.navigate(`${url}/#catalog`);
  await page.waitFor(
    `Boolean(document.querySelector("main#workspace [data-testid='catalog-area-requirements'] button"))`,
  );
  await page.evalJs(`sessionStorage.clear();`);
  await page.navigate("about:blank");
  await page.navigate(`${url}/#catalog`);
  await page.waitFor(
    `Boolean(document.querySelector("main#workspace [data-testid='catalog-area-requirements'] button"))`,
  );
  const overflow = await page.evalJs<boolean>(
    `document.documentElement.scrollWidth > document.documentElement.clientWidth`,
  );
  assert.equal(overflow, false, "mobile #catalog must not overflow horizontally");
  await assertMobileToggle(page);
  const mark = await page.evalJs<string>(`document.querySelector("[data-testid='nav-brand-mark']")?.textContent || ""`);
  assert.equal(mark, "m·");
  await clickCenter(page, `document.querySelector("main#workspace [data-testid='catalog-area-requirements'] button")`);
  await page.waitFor(`Boolean(document.querySelector("[data-testid='catalog-row-requirement']"))`);
  await clickCenter(page, `document.querySelector("[data-testid='catalog-row-requirement'] button")`);
  await page.waitFor(`Boolean(document.querySelector("[role='dialog'] .cat-preview"))`);
  const dialogW = await page.evalJs<number>(
    `Math.round(document.querySelector("[role='dialog']").getBoundingClientRect().width)`,
  );
  assert.ok(dialogW >= 388, `mobile sheet must span viewport width, got ${String(dialogW)}`);
  await clickCenter(page, `document.querySelector("[role='dialog'] button[aria-label]")`);
  await page.waitFor(`!document.querySelector("[role='dialog']")`);
  await assertFocusReturned(page, "mobile Close click");
}

void test(
  "browser regression: #catalog separate counts, About type sheet contrast in light/dark, and 390px layout",
  { timeout: 60_000 },
  async () => {
    const server = await startMemoryWebServer();
    const page = await launchCdpPage();
    try {
      await server.invoke("workspace.create", { name: "Catalog Test", template: "product-management", language: "ru" });
      await verifyDesktopCatalog(page, server.url);
      await verifyMobileCatalog(page, server.url);
    } finally {
      await page.close();
      await server.stop();
    }
  },
);
