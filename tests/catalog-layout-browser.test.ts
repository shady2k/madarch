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
    const link = document.querySelector("main#workspace .cat-preview a.ui-button[href]");
    if (!link) throw new Error("catalog action link button not found");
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

async function verifyDesktopCatalog(page: CdpPage, url: string): Promise<void> {
  await page.setViewport(1284, 900);
  await page.navigate(`${url}/#catalog`);
  await page.waitFor(`Boolean(document.querySelector("main#workspace .cat-preview a.ui-button[href]"))`);
  const layout = await page.evalJs<{ listLeft: number; detailLeft: number }>(`(() => {
    const root = document.querySelector("main#workspace .cat-root");
    return {
      listLeft: Math.round(root.querySelector("button[aria-current='true']").getBoundingClientRect().left),
      detailLeft: Math.round(root.querySelector(".cat-preview").getBoundingClientRect().left),
    };
  })()`);
  assert.ok(layout.detailLeft > layout.listLeft, `expected side-by-side layout, got ${JSON.stringify(layout)}`);
  assert.ok((await measureActionLinkContrast(page, "light")) >= 15, "light theme action link contrast < 15:1");
  assert.ok((await measureActionLinkContrast(page, "dark")) >= 15, "dark theme action link contrast < 15:1");
}

async function assertOpenedMobilePreview(page: CdpPage): Promise<void> {
  const opened = await page.evalJs<{ h1Left: number; previewLeft: number; h2Left: number; padLeft: string }>(`(() => {
    const h1 = document.querySelector("main#workspace h1");
    const preview = document.querySelector("main#workspace .cat-preview");
    return {
      h1Left: Math.round(h1.getBoundingClientRect().left),
      previewLeft: Math.round(preview.getBoundingClientRect().left),
      h2Left: Math.round(preview.querySelector("h2").getBoundingClientRect().left),
      padLeft: getComputedStyle(preview).paddingLeft,
    };
  })()`);
  assert.equal(opened.padLeft, "0px");
  assert.ok(Math.abs(opened.previewLeft - opened.h1Left) <= 1, `preview left ${String(opened.previewLeft)} != h1`);
  assert.ok(Math.abs(opened.h2Left - opened.previewLeft) <= 1, `h2 left ${String(opened.h2Left)} != preview`);
  assert.ok(opened.previewLeft <= 30, `unexpected extra left offset: ${String(opened.previewLeft)}px`);
}

async function verifyMobileCatalog(page: CdpPage, url: string): Promise<void> {
  await page.navigate("about:blank");
  await page.setViewport(390, 844);
  await page.navigate(`${url}/#catalog`);
  await page.waitFor(`Boolean(document.querySelector("main#workspace .cat-root button[aria-expanded]"))`);
  const before = await page.evalJs<number>(
    `Math.round(document.querySelector("main#workspace .cat-preview")?.getBoundingClientRect().width || 0)`,
  );
  assert.equal(before, 0, "mobile detail preview must start hidden");
  await clickCenter(
    page,
    `[...document.querySelectorAll("main#workspace .cat-root button[aria-expanded='false']")].find((b) => b.className.includes("min-h-[52px]"))`,
  );
  await page.waitFor(`Boolean(document.querySelector("main#workspace .cat-root button[aria-current]"))`);
  await clickCenter(page, `document.querySelector("main#workspace .cat-root button[aria-current]")`);
  await page.waitFor(`(document.querySelector("main#workspace .cat-preview")?.getBoundingClientRect().width || 0) > 0`);
  await assertOpenedMobilePreview(page);
  await clickCenter(page, `document.querySelector("main#workspace .cat-preview button")`);
  await page.waitFor(
    `(document.querySelector("main#workspace .cat-preview")?.getBoundingClientRect().width || 0) === 0`,
  );
  const listVisible = await page.evalJs<boolean>(
    `(document.querySelector("main#workspace .cat-root button[aria-expanded]")?.getBoundingClientRect().width || 0) > 0`,
  );
  assert.equal(listVisible, true, "catalog list must return after clicking back");
}

void test(
  "browser regression: #catalog action link computed contrast in light/dark and 390px list-detail navigation",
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
