import { graphRow, type GraphRow } from "../packages/contracts/graph/src/index.ts";
import { browserWorkspaceCalls, browserWorkspaceOps as ops } from "../test-support/browser-workspace-operations.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { verifyBoard } from "./glossary-board-browser.test.ts";
import { launchCdpPage, startMemoryWebServer, type CdpPage } from "./ui-browser-cdp.test.ts";

interface Box {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

interface ToolbarMetrics {
  readonly main: Box;
  readonly bar: Box;
  readonly barChromeY: number;
  readonly viewBtn: Box;
  readonly search: Box;
  readonly filterBtn: Box;
  readonly viewportWidth: number;
  readonly docOverflowX: boolean;
  readonly mainOverflowX: boolean;
  readonly barOverflowX: boolean;
  readonly surfaceCard: string;
}

interface TestServer {
  readonly url: string;
  invoke(operation: string, input: GraphRow): Promise<GraphRow>;
  stop(): Promise<void>;
}

function boxesOverlap(a: Box, b: Box): boolean {
  return a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1;
}

async function openTestServer(): Promise<TestServer> {
  const url = process.env.MADARCH_TEST_URL?.trim();
  if (!url) return startMemoryWebServer();
  return {
    url,
    async invoke(operation, input) {
      const res = await fetch(`${url}/api/operations/invoke?name=${encodeURIComponent(operation)}`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-madarch-request": "invoke" },
        body: JSON.stringify(input),
      });
      if (!res.ok) throw new Error(`${operation} failed with HTTP ${String(res.status)}`);
      return graphRow.parse(await res.json());
    },
    stop: () => Promise.resolve(),
  };
}

async function readToolbarMetrics(page: CdpPage, theme: "light" | "dark"): Promise<ToolbarMetrics> {
  return page.evalJs<ToolbarMetrics>(`(() => {
    document.documentElement.dataset.theme = ${JSON.stringify(theme)};
    const main = document.querySelector("main#workspace");
    const search = main?.querySelector("input[type=search]");
    const bar = search?.parentElement;
    const viewBtn = bar?.querySelector("button[aria-haspopup]");
    const filterBtn = bar ? [...bar.querySelectorAll("button")].find((b) => b !== viewBtn) : null;
    if (!main || !bar || !viewBtn || !search || !filterBtn) throw new Error("glossary toolbar controls not found");
    const rect = (el) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
    };
    const style = getComputedStyle(bar);
    const px = (v) => Number.parseFloat(v) || 0;
    return {
      main: rect(main),
      bar: rect(bar),
      barChromeY: px(style.paddingTop) + px(style.paddingBottom) + px(style.borderTopWidth) + px(style.borderBottomWidth),
      viewBtn: rect(viewBtn),
      search: rect(search),
      filterBtn: rect(filterBtn),
      viewportWidth: window.innerWidth,
      docOverflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
      mainOverflowX: main.scrollWidth > main.clientWidth + 1,
      barOverflowX: bar.scrollWidth > bar.clientWidth + 1,
      surfaceCard: getComputedStyle(document.documentElement).getPropertyValue("--surface-card").trim(),
    };
  })()`);
}

function assertBoxWithin(box: Box, bounds: Box, viewportWidth: number, label: string): void {
  assert.ok(box.width > 0 && box.height > 0, `${label}: element must be visible`);
  assert.ok(box.left >= bounds.left - 1, `${label}: clipped on left`);
  assert.ok(box.right <= bounds.right + 1, `${label}: clipped on right`);
  assert.ok(
    box.left >= -1 && box.right <= viewportWidth + 1,
    `${label}: exceeds viewport (${String(viewportWidth)}px)`,
  );
}

function assertVisibleBounds(m: ToolbarMetrics, viewportWidth: number, label: string): void {
  assert.equal(m.viewportWidth, viewportWidth, `${label}: unexpected viewport width`);
  assert.equal(m.docOverflowX, false, `${label}: unexpected document horizontal overflow`);
  assert.equal(m.mainOverflowX, false, `${label}: unexpected main#workspace horizontal overflow`);
  assert.equal(m.barOverflowX, false, `${label}: unexpected toolbar horizontal overflow`);
  assertBoxWithin(m.bar, m.main, viewportWidth, `${label}: toolbar vs main`);
  for (const [name, box] of [
    ["viewBtn", m.viewBtn],
    ["search", m.search],
    ["filterBtn", m.filterBtn],
  ] as const) {
    assertBoxWithin(box, m.bar, viewportWidth, `${label}: ${name} vs bar`);
    assertBoxWithin(box, m.main, viewportWidth, `${label}: ${name} vs main`);
  }
}

function assertDesktopSingleRow(m: ToolbarMetrics, viewportWidth: number, theme: string): void {
  const label = `${theme} ${String(viewportWidth)}px`;
  assertVisibleBounds(m, viewportWidth, label);
  assert.ok(m.search.width >= 140, `${label}: search input too narrow`);
  assert.ok(
    m.viewBtn.width < m.bar.width * 0.4,
    `${label}: view switcher took ${String(Math.round(m.viewBtn.width))}px of ${String(Math.round(m.bar.width))}px`,
  );
  assert.ok(Math.abs(m.viewBtn.top - m.search.top) <= 6, `${label}: viewBtn.top != search.top`);
  assert.ok(Math.abs(m.filterBtn.top - m.search.top) <= 6, `${label}: filterBtn.top != search.top`);
  assert.ok(m.viewBtn.right <= m.search.left + 1, `${label}: viewBtn overlaps search`);
  assert.ok(m.search.right <= m.filterBtn.left + 1, `${label}: search overlaps filterBtn`);
  const rowHeight = Math.max(m.viewBtn.height, m.search.height, m.filterBtn.height);
  const expectedBarHeight = rowHeight + m.barChromeY;
  assert.ok(m.barChromeY <= 24, `${label}: unexpected toolbar vertical chrome ${String(m.barChromeY)}px`);
  assert.ok(
    m.bar.height >= rowHeight && m.bar.height <= expectedBarHeight + 4 && m.bar.height < rowHeight * 2,
    `${label}: toolbar height ${String(m.bar.height)}px does not match single row (${String(expectedBarHeight)}px)`,
  );
}

function assertMobileSingleRow(m: ToolbarMetrics, viewportWidth: number, theme: string): void {
  const label = `${theme} ${String(viewportWidth)}px`;
  assertVisibleBounds(m, viewportWidth, label);
  assert.ok(Math.abs(m.viewBtn.top - m.search.top) <= 6, `${label}: view and search must share a row`);
  assert.ok(Math.abs(m.filterBtn.top - m.search.top) <= 6, `${label}: filter and search must share a row`);
  assert.equal(boxesOverlap(m.viewBtn, m.search), false, `${label}: viewBtn overlaps search`);
  assert.equal(boxesOverlap(m.viewBtn, m.filterBtn), false, `${label}: viewBtn overlaps filterBtn`);
  assert.equal(boxesOverlap(m.search, m.filterBtn), false, `${label}: search overlaps filterBtn`);
}

async function verifyGlossaryViewport(page: CdpPage, url: string, width: number, height: number): Promise<void> {
  await page.setViewport(width, height);
  await page.navigate(`${url}/#glossary`);
  await page.waitFor(`Boolean(document.querySelector("main#workspace input[type=search]"))`);
  const light = await readToolbarMetrics(page, "light");
  const dark = await readToolbarMetrics(page, "dark");
  assert.notEqual(light.surfaceCard, dark.surfaceCard, "light and dark themes must expose distinct card surfaces");
  if (width >= 1000) {
    assertDesktopSingleRow(light, width, "light");
    assertDesktopSingleRow(dark, width, "dark");
    await assertTermCodeOnOneLine(page);
  } else {
    assertMobileSingleRow(light, width, "light");
    assertMobileSingleRow(dark, width, "dark");
  }
}

async function assertTermCodeOnOneLine(page: CdpPage): Promise<void> {
  const code = 'document.querySelectorAll(".gl-page button > span:first-child")';
  const find = `[...${code}].find((span) => span.textContent === "TERM-ACP-SESSION")`;
  await page.waitFor(`Boolean(${find})`);
  const lines = await page.evalJs<number>(`(async () => {
    await document.fonts.ready;
    const range = document.createRange();
    range.selectNodeContents(${find});
    return range.getClientRects().length;
  })()`);
  assert.equal(lines, 1, "the term code must fit on one line at desktop width");
}

async function verifySettingsDeeplink(page: CdpPage, url: string): Promise<void> {
  await page.navigate(`${url}/#settings`);
  await page.waitFor(`document.querySelector('[data-settings-section="interface"]') !== null`);
  await page.evalJs(`location.hash = "#settings?section=catalogs"; void 0`);
  await page.waitFor(`document.querySelector(".pref-side button:disabled") !== null`);
  const reason = await page.evalJs<{ hint: number; button: number }>(`(() => {
    const button = document.querySelector(".pref-side button:disabled");
    const hint = document.getElementById(button.getAttribute("aria-describedby"));
    return { hint: hint.getBoundingClientRect().top, button: button.getBoundingClientRect().bottom };
  })()`);
  assert.ok(reason.hint >= reason.button, `catalog hint position: ${JSON.stringify(reason)}`);
  await page.evalJs(`history.back(); void 0`);
  await page.waitFor(`!document.querySelector(".pref-side")`);
}

void test(
  "browser regression: #glossary toolbar renders single row at 1440px and 390px in light/dark",
  { timeout: 60_000 },
  async () => {
    const server = await openTestServer();
    let page: CdpPage | undefined;
    try {
      page = await launchCdpPage();
      await browserWorkspaceCalls(server)(ops.create, {
        name: "Glossary Test",
        template: "product-management",
        plugins: ["glossary-term"],
        language: "ru",
      });
      await browserWorkspaceCalls(server)(ops.createGlossaryTerm, {
        requestId: "req-glossary-1",
        identifier: "TRM-1",
        name: "Kernel",
        definition: "Minimal runtime core",
        status: "active",
      });
      await browserWorkspaceCalls(server)(ops.createGlossaryTerm, {
        requestId: "req-glossary-2",
        identifier: "TERM-ACP-SESSION",
        name: "A term with a longer heading to exercise the card layout",
        definition: "A long definition ".repeat(20),
        status: "active",
      });
      await verifyGlossaryViewport(page, server.url, 1440, 900);
      await verifyGlossaryViewport(page, server.url, 390, 844);
      await verifySettingsDeeplink(page, server.url);
      await verifyBoard(page, server.url);
    } finally {
      try {
        await page?.close();
      } finally {
        await server.stop();
      }
    }
  },
);
