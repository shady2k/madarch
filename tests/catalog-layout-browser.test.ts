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
  const pt = await page.evalJs<{ x: number; y: number } | null>(`(() => {
    const el = ${selectorJs};
    if (!el) return null;
    el.scrollIntoView({ block: "center" });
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
  const areaText = await page.evalJs<string>(
    `document.querySelector("main#workspace [data-testid='catalog-area-requirements'] button")?.textContent || ""`,
  );
  assert.match(areaText, /·/);
  await clickCenter(page, `document.querySelector("main#workspace [data-testid='catalog-area-requirements'] button")`);
  await page.waitFor(`Boolean(document.querySelector("[data-testid='catalog-row-requirement']"))`);
  await clickCenter(page, `document.querySelector("[data-testid='catalog-row-requirement'] button")`);
  await page.waitFor(`Boolean(document.querySelector("[role='dialog'] .cat-preview a.ui-button[href]"))`);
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
  const ver = await page.evalJs<string>(
    `document.querySelector("[data-testid='nav-brand-version-mobile']")?.textContent || ""`,
  );
  assert.equal(ver, "v2");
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
