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
    const dialog = el.closest("[role='dialog']");
    if (!dialog) el.scrollIntoView({ block: "center" });
    else void getComputedStyle(dialog).transform;
    const anims = [...el.getAnimations(), ...(dialog?.getAnimations() ?? [])];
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

async function assertCatalogLayout(page: CdpPage, width: number, height: number): Promise<void> {
  await page.setViewport(width, height);
  const layout = await page.evalJs<{
    menuVisible: boolean;
    toggleVisible: boolean;
    sideBySide: boolean;
    completeRows: number;
    overflow: boolean;
    fonts: string[];
  }>(`(() => {
    const toggle = document.querySelector("[data-testid='catalog-area-toggle']");
    const menu = document.querySelector("[data-testid='catalog-area-menu']");
    const rows = [...document.querySelectorAll("[data-testid^='catalog-row-']")];
    const page = document.querySelector(".cat-page");
    const scroller = page.closest(".shell-scroll");
    scroller.scrollTop = 0;
    const { top, bottom } = scroller.getBoundingClientRect();
    const first = rows[0].getBoundingClientRect();
    const area = menu.getBoundingClientRect();
    const font = (selector) => getComputedStyle(document.querySelector(selector)).fontFamily;
    return {
      menuVisible: area.height > 0,
      toggleVisible: toggle.getBoundingClientRect().height > 0,
      sideBySide: Math.abs(area.top - first.top) <= 2 && area.right < first.left,
      completeRows: rows.filter((row) => {
        const bounds = row.getBoundingClientRect();
        return bounds.top >= top && bounds.bottom <= bottom;
      }).length,
      overflow: document.documentElement.scrollWidth > innerWidth,
      fonts: [".cat-page h1", ".cat-page h2 a", ".cat-page input"].map(font),
    };
  })()`);
  assert.equal(layout.menuVisible, width >= 1180, `${String(width)}px: area column visibility`);
  assert.equal(layout.toggleVisible, width < 1180, `${String(width)}px: compact selector visibility`);
  assert.equal(layout.sideBySide, width >= 1180, `${String(width)}px: area column placement`);
  assert.equal(layout.overflow, false, `${String(width)}px: horizontal overflow`);
  assert.match(layout.fonts[0] ?? "", /system-ui/, `${String(width)}px: catalog heading font`);
  assert.equal(new Set(layout.fonts).size, 1, `${String(width)}px: catalog typography ${layout.fonts.join(" / ")}`);
  if (width === 1284) assert.ok(layout.completeRows >= 11, `Expected 11 full rows, got ${String(layout.completeRows)}`);
}

async function verifyFilterPersistence(page: CdpPage): Promise<void> {
  await page.setViewport(1179, 900);
  await clickCenter(page, `document.querySelector("[data-testid='catalog-area-toggle']")`);
  await clickCenter(page, `document.querySelector("[data-testid='catalog-area-tasks'] button")`);
  await page.waitFor(`location.hash.includes("area=tasks")`);
  await page.waitFor(`Boolean(document.querySelector("[data-testid='catalog-row-task']"))`);
  const row = `document.querySelector("[data-testid='catalog-row-task']")`;
  const titleLink = `${row}.querySelector("h2 a")`;
  const countLink = `${row}.querySelector("div.flex a")`;
  assert.equal(await page.evalJs(`${titleLink}.href`), await page.evalJs(`${countLink}.href`));
  for (const link of [titleLink, countLink]) {
    await clickCenter(page, link);
    await page.waitFor(`!document.querySelector(".cat-page") && location.hash.includes("task.list")`);
    await page.evalJs(`history.back()`);
    await page.waitFor(
      `location.hash.includes("area=tasks") && Boolean(document.querySelector("[data-testid='catalog-row-task']"))`,
    );
  }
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
  const layout = await page.evalJs<{ width: number; fontSize: string; font: string; sectionFonts: string[] }>(`(() => {
    const sheet = document.querySelector("[role='dialog']");
    const title = getComputedStyle(sheet.querySelector("h2"));
    const sectionFonts = [...sheet.querySelectorAll(".cat-preview h3")].map((h3) => getComputedStyle(h3).fontFamily);
    return { width: sheet.getBoundingClientRect().width, fontSize: title.fontSize, font: title.fontFamily, sectionFonts };
  })()`);
  assert.ok(Math.abs(layout.width - 420) <= 0.5, `expected desktop sheet width ~420px, got ${String(layout.width)}`);
  assert.equal(layout.fontSize, "24px");
  assert.match(layout.font, /system/i);
  assert.deepEqual(layout.sectionFonts, [layout.font, layout.font]);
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
  for (const [width, height] of [
    [1440, 900],
    [1284, 754],
    [1180, 900],
    [1179, 900],
  ] as const) {
    await assertCatalogLayout(page, width, height);
  }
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
  await verifyFilterPersistence(page);
}

async function verifyMobileCatalog(page: CdpPage, url: string): Promise<void> {
  await page.navigate("about:blank");
  await page.setViewport(390, 844);
  await page.navigate(`${url}/#catalog`);
  const reqSel = `Boolean(document.querySelector("main#workspace [data-testid='catalog-area-requirements'] button"))`;
  await page.waitFor(reqSel);
  await page.evalJs(`sessionStorage.clear();`);
  await page.navigate("about:blank");
  await page.navigate(`${url}/#catalog`);
  await page.waitFor(reqSel);
  const overflow = await page.evalJs<boolean>(
    `document.documentElement.scrollWidth > document.documentElement.clientWidth`,
  );
  assert.equal(overflow, false, "mobile #catalog must not overflow horizontally");
  await assertCatalogLayout(page, 390, 844);
  const mark = await page.evalJs<string>(`document.querySelector("[data-testid='nav-brand-mark']")?.textContent || ""`);
  assert.equal(mark, "m·");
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
  "browser regression: #catalog responsive layout, filter persistence, and About type sheet",
  { timeout: 90_000 },
  async () => {
    const server = await startMemoryWebServer();
    const page = await launchCdpPage();
    try {
      await server.invoke("workspace.create", { name: "Catalog Test", template: "product-management", language: "ru" });
      await server.invoke("workspace.update-plugins", { enable: ["person", "document", "database", "table"] });
      await verifyDesktopCatalog(page, server.url);
      await verifyMobileCatalog(page, server.url);
      await page.evalJs(`(async () => {
        const { localization } = await import("/platform/madarch-contract-i18n.js");
        localization().select("ru");
        document.documentElement.dataset.theme = "dark";
      })()`);
      await page.waitFor(`document.querySelector(".cat-page h1")?.textContent === "Каталог сущностей"`);
      await assertCatalogLayout(page, 390, 844);
      await assertCatalogLayout(page, 1284, 754);
      await clickCenter(page, `document.querySelector(".cat-page header a[href='#settings']")`);
      await page.waitFor(`location.hash.startsWith("#settings") && !document.querySelector(".cat-page")`);
    } finally {
      await page.close();
      await server.stop();
    }
  },
);
