import { graphRow } from "../packages/contracts/graph/src/index.ts";
import { defineEntityTestOperation } from "../test-support/entity-test-operations.ts";
import { browserWorkspaceCalls, browserWorkspaceOps as ops } from "../test-support/browser-workspace-operations.ts";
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
    const link = document.querySelector(".cat-preview a.ui-button[href]");
    if (!link) throw new Error("catalog action link button not found on type page");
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

const retentionNotesExpr = `(document.querySelector(".cat-page").textContent ?? "").split("records and relationships are kept").length - 1`;

async function assertRetentionNotes(page: CdpPage, expected: number): Promise<void> {
  assert.equal(await page.evalJs<number>(retentionNotesExpr), expected, `retention notices: ${String(expected)}`);
}

type CatalogLayout = {
  menuVisible: boolean;
  toggleVisible: boolean;
  toggleOnFilterRow: boolean;
  sideBySide: boolean;
  completeRows: number;
  firstRowHeight: number;
  controlHeights: { toggle: number; search: number; status: number };
  overflow: boolean;
  fonts: string[];
};

async function readCatalogLayout(page: CdpPage) {
  return page.evalJs<CatalogLayout>(`(() => {
    const toggle = document.querySelector("[data-testid='catalog-area-toggle']");
    const menu = document.querySelector("[data-testid='catalog-area-menu']");
    const rows = [...document.querySelectorAll("[data-testid^='catalog-row-']")];
    const page = document.querySelector(".cat-page");
    const scroller = page.closest(".shell-scroll");
    scroller.scrollTop = 0;
    const { top, bottom } = scroller.getBoundingClientRect();
    const first = rows[0].getBoundingClientRect();
    const area = menu.getBoundingClientRect();
    const toggleRect = toggle.getBoundingClientRect();
    const search = page.querySelector("input[type=search]").getBoundingClientRect();
    const status = document.querySelector("[data-testid='catalog-status']").getBoundingClientRect();
    const font = (selector) => getComputedStyle(document.querySelector(selector)).fontFamily;
    const completeRows = rows.filter((row) => {
      const bounds = row.getBoundingClientRect();
      return bounds.top >= top && bounds.bottom <= bottom;
    }).length;
    return {
      menuVisible: area.height > 0,
      toggleVisible: toggleRect.height > 0,
      toggleOnFilterRow: toggleRect.height === 0 || Math.abs(toggleRect.top - search.top) <= 4,
      sideBySide: Math.abs(area.top - first.top) < 60 && area.right < first.left,
      completeRows,
      firstRowHeight: Math.round(first.height),
      controlHeights: {
        toggle: Math.round(toggleRect.height),
        search: Math.round(search.height),
        status: Math.round(status.height),
      },
      overflow: document.documentElement.scrollWidth > innerWidth,
      fonts: [".cat-page h1", ".cat-page li a", ".cat-page input"].map(font),
    };
  })()`);
}

async function readMobileRowLayout(page: CdpPage) {
  return page.evalJs<{
    toggleBesideTitle: boolean;
    descriptionBelowTitle: boolean;
    metaBelowDescription: boolean;
    metaText: string;
    pinBelowDescription: boolean;
  }>(`(() => {
    const row = document.querySelector("[data-testid^='catalog-row-']");
    const box = (el) => (el ? el.getBoundingClientRect() : null);
    const title = box(row.children[0]);
    const toggleBtn = box(row.querySelector("[role='switch']"));
    const description = box(row.querySelector("p"));
    const metaEl = row.children[2];
    const meta = box(metaEl);
    const pin = box(row.children[3]);
    const below = (el, base) => Boolean(el && base && el.top >= base.bottom - 1);
    return {
      toggleBesideTitle: Boolean(title && toggleBtn && toggleBtn.left >= title.right && Math.abs(toggleBtn.top - title.top) < 12),
      descriptionBelowTitle: below(description, title),
      metaBelowDescription: below(meta, description),
      metaText: metaEl?.textContent?.trim() ?? "",
      pinBelowDescription: below(pin, description),
    };
  })()`);
}

async function readMetaLabelState(page: CdpPage) {
  return page.evalJs<{ descriptionMarginBottom: string; labelVisible: boolean; labelText: string }>(`(() => {
    const firstRow = document.querySelector("[data-testid^='catalog-row-']");
    const description = firstRow?.querySelector("p");
    const labels = [...document.querySelectorAll("[data-testid^='catalog-row-'] span")].filter((el) =>
      el.textContent?.trim().endsWith("·"),
    );
    return {
      descriptionMarginBottom: description ? getComputedStyle(description).marginBottom : "",
      labelVisible: labels.some((el) => getComputedStyle(el).display !== "none"),
      labelText: labels[0]?.textContent?.trim() ?? "",
    };
  })()`);
}

async function assertCatalogLayout(page: CdpPage, width: number, height: number): Promise<void> {
  await page.setViewport(width, height);
  const layout = await readCatalogLayout(page);
  assert.equal(layout.menuVisible, width >= 1180, `${String(width)}px: area column visibility`);
  assert.equal(layout.toggleVisible, width < 1180, `${String(width)}px: compact selector visibility`);
  assert.equal(layout.toggleOnFilterRow, true, `${String(width)}px: compact selector shares the filter row`);
  assert.equal(layout.sideBySide, width >= 1180, `${String(width)}px: area column placement`);
  await assertRetentionNotes(page, 0);
  assert.equal(layout.overflow, false, `${String(width)}px: horizontal overflow`);
  assert.match(layout.fonts[0] ?? "", /system-ui/, `${String(width)}px: catalog heading font`);
  assert.equal(new Set(layout.fonts).size, 1, `${String(width)}px: catalog typography ${layout.fonts.join(" / ")}`);
  assert.ok(layout.completeRows > 0, "expected at least one visible catalog row");
  const metaLabel = await readMetaLabelState(page);
  assert.equal(metaLabel.descriptionMarginBottom, "0px", `${String(width)}px: row description margin-bottom reset`);
  assert.equal(metaLabel.labelVisible, width < 700, `${String(width)}px: meta label visibility on narrow width`);
  if (width < 700) assert.match(metaLabel.labelText, /^(Records|Записей) ·$/, "390px: localized mobile meta label");
  if (width === 1440 && height === 900) {
    assert.equal(layout.firstRowHeight, 53, "1440×900: target catalog row height");
    assert.equal(layout.completeRows, 12, "1440×900: full catalog rows visible");
  }
  if (width === 390) {
    assert.deepEqual(
      layout.controlHeights,
      { toggle: 32, search: 32, status: 32 },
      "390px: catalog filter controls share the 32px page-control height",
    );
    const mobile = await readMobileRowLayout(page);
    assert.equal(mobile.toggleBesideTitle, true, "390px: switch stays beside the title");
    assert.equal(mobile.descriptionBelowTitle, true, "390px: description sits below the title");
    assert.equal(mobile.metaBelowDescription, true, "390px: count sits below the description");
    assert.match(mobile.metaText, /^(Records|Записей) · \d+$/, "390px: visible label sits beside the count");
    assert.equal(mobile.pinBelowDescription, true, "390px: pin sits below the description");
  }
}

async function verifyFilterPersistence(page: CdpPage): Promise<void> {
  await page.setViewport(1179, 900);
  await clickCenter(page, `document.querySelector("[data-testid='catalog-area-toggle']")`);
  await clickCenter(page, `document.querySelector("[data-testid='catalog-area-tasks'] button")`);
  await page.waitFor(`location.hash.includes("area=tasks")`);
  await page.waitFor(`Boolean(document.querySelector("[data-testid='catalog-row-task']"))`);
  const row = `document.querySelector("[data-testid='catalog-row-task']")`;
  const titleLink = `${row}.querySelector("a[href*='type=task.list']")`;
  const countLink = `${row}.querySelector("a[href^='#object/']")`;
  assert.equal(await page.evalJs(`Boolean(${titleLink})`), true, "title links to type details");
  const href = await page.evalJs<string>(`${countLink}.getAttribute("href")`);
  assert.equal(await page.evalJs(`${row}.querySelector("[data-icon='info']")`), null, "no inline info icon");
  await clickCenter(page, countLink);
  await page.waitFor(`!document.querySelector(".cat-page") && location.hash === ${JSON.stringify(href)}`);
  await page.evalJs(`history.back()`);
  await page.waitFor(
    `location.hash.includes("area=tasks") && Boolean(document.querySelector("[data-testid='catalog-row-task']"))`,
  );
  await page.evalJs(`sessionStorage.clear();`);
}

async function assertDesktopTypePage(page: CdpPage): Promise<void> {
  await page.setViewport(1284, 900);
  await page.waitFor(`Boolean(document.querySelector('[data-testid="catalog-type-page"]'))`);
  const layout = await page.evalJs<{
    width: number;
    fontSize: string;
    font: string;
    sectionFonts: string[];
    hasDialog: boolean;
  }>(`(() => {
    const preview = document.querySelector('[data-testid="catalog-type-page"]');
    const heading = preview.querySelector("h1");
    const title = getComputedStyle(heading.querySelector(".ui-inline-content") ?? heading);
    const sectionFonts = [...preview.querySelectorAll("h2")].map((h) => getComputedStyle(h).fontFamily);
    return {
      width: preview.getBoundingClientRect().width,
      fontSize: title.fontSize,
      font: title.fontFamily,
      sectionFonts,
      hasDialog: Boolean(document.querySelector("[role='dialog']")),
    };
  })()`);
  assert.equal(layout.hasDialog, false, "type page must not be rendered inside a sheet");
  assert.ok(layout.width >= 700, `expected full-width type page, got ${String(layout.width)}px`);
  assert.equal(layout.fontSize, "26px");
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
  const inspect = `document.querySelector("[data-testid='catalog-row-requirement'] a[href*='type=requirement.list']")`;
  await clickCenter(page, inspect);
  await page.waitFor(`Boolean(document.querySelector('[data-testid="catalog-type-page"]'))`);
  assert.equal(await page.evalJs(`Boolean(document.querySelector("[role='dialog']"))`), false);
  assert.equal(await page.evalJs(`location.hash.includes("type=requirement.list")`), true);
  await page.waitFor(`Boolean(document.querySelector('[data-testid="type-schema-diagram"]'))`);
  await page.waitFor(`Boolean(document.querySelector('[data-testid="type-page-tabs-records"]'))`);
  await assertDesktopTypePage(page);
  assert.ok((await measureActionLinkContrast(page, "light")) >= 15, "light theme action link contrast < 15:1");
  assert.ok((await measureActionLinkContrast(page, "dark")) >= 15, "dark theme action link contrast < 15:1");
  await clickCenter(page, `document.querySelector('[data-testid="catalog-type-page"] [data-testid="trail"] a')`);
  await page.waitFor(`Boolean(document.querySelector('[data-testid="catalog-row-requirement"]'))`);
  assert.equal(await page.evalJs(`Boolean(document.querySelector('[data-testid="catalog-type-page"]'))`), false);
  await verifyFilterPersistence(page);
}

async function assertMobileHeaderLayout(page: CdpPage): Promise<void> {
  const header = await page.evalJs<{ ok: boolean; boxes: number[][] }>(`(() => {
    const rect = (selector) => {
      const el = document.querySelector(selector);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return [Math.round(r.left), Math.round(r.right), Math.round(r.top), Math.round(r.bottom)];
    };
    const boxes = [
      rect(".shell-brand"),
      rect("[data-testid='phone-menu']"),
      rect(".ui-space-switcher"),
      rect("[data-testid='search-toggle']"),
      rect(".shell-actions"),
    ];
    const ok = boxes.every((b, i) => b && b[0] >= 0 && b[1] <= innerWidth && (i === 0 || (boxes[i - 1] && boxes[i - 1][1] <= b[0])));
    return { ok, boxes };
  })()`);
  assert.equal(header.ok, true, `390px: header controls must not overlap: ${JSON.stringify(header.boxes)}`);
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
  await assertMobileHeaderLayout(page);
  const mark = await page.evalJs<string>(`document.querySelector("[data-testid='nav-brand-mark']")?.textContent || ""`);
  assert.equal(mark, "m·");
  await page.waitFor(`Boolean(document.querySelector("[data-testid='catalog-row-requirement']"))`);
  await clickCenter(
    page,
    `document.querySelector("[data-testid='catalog-row-requirement'] a[href*='type=requirement.list']")`,
  );
  await page.waitFor(`Boolean(document.querySelector('[data-testid="catalog-type-page"]'))`);
  assert.equal(await page.evalJs(`Boolean(document.querySelector("[role='dialog']"))`), false);
  await page.waitFor(`Boolean(document.querySelector('[data-testid="type-schema-diagram"]'))`);
  const layout = await page.evalJs<{ width: number; overflow: boolean }>(`(() => ({
    width: Math.round(document.querySelector('[data-testid="catalog-type-page"]').getBoundingClientRect().width),
    overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
  }))()`);
  assert.equal(layout.overflow, false, "mobile type page must not overflow horizontally");
  assert.ok(layout.width <= 390 && layout.width >= 320, `mobile type page width: ${String(layout.width)}`);
  await clickCenter(page, `document.querySelector('[data-testid="catalog-type-page"] [data-testid="trail"] a')`);
  await page.waitFor(`Boolean(document.querySelector("[data-testid='catalog-row-requirement']"))`);
}

const rowSelector = (id: string) => `[data-testid="catalog-row-${id}"]`;
const select = (selector: string) => `document.querySelector(${JSON.stringify(selector)})`;

async function verifyServiceFilter(page: CdpPage): Promise<void> {
  const service = select('[data-testid="catalog-service"]');
  const rows = ["data-query", "saved-view"].map((id) => select(rowSelector(id)));
  for (const row of rows) assert.equal(await page.evalJs(`Boolean(${row})`), false);
  await clickCenter(page, service);
  await page.waitFor(rows.map((row) => `Boolean(${row})`).join(" && "));
  assert.equal(await page.evalJs(`Boolean(${select(rowSelector("requirement"))})`), false);
  await clickCenter(page, service);
  await page.waitFor(`Boolean(${select(rowSelector("requirement"))})`);
}

type Box = { left: number; right: number; top: number; bottom: number; width: number; height: number };
type PluginRowDetailsLayout = {
  rowWidth: number;
  panelWidth: number;
  panelRight: number;
  panelRow: string;
  panelVariant: string;
  panelBelowToggle: boolean;
  toggleColumn: string;
  actionRight: number;
  buttonsOverlap: boolean;
  buttons: Array<{ label: string; box: Box }>;
};

async function measurePluginRowDetails(page: CdpPage, rowExpr: string, width: number): Promise<PluginRowDetailsLayout> {
  await page.setViewport(width, 900);
  return page.evalJs<PluginRowDetailsLayout>(`(() => {
    const row = ${rowExpr};
    const toggle = row.querySelector('[role="switch"]');
    const describedBy = toggle?.getAttribute("aria-describedby");
    const panel = describedBy ? document.getElementById(describedBy) : null;
    const action = panel?.querySelector('.ui-plugin-switch-actions');
    const buttons = [...(panel?.querySelectorAll('button') ?? [])].filter((el) =>
      ["Disable", "Cancel"].includes(el.textContent?.trim() ?? ""),
    );
    if (!toggle || !panel || !action) throw new Error("plugin switch panel is missing");
    const box = (el) => {
      const b = el.getBoundingClientRect();
      return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, width: b.width, height: b.height };
    };
    const t = box(toggle);
    const p = box(panel);
    const boxes = buttons.map((el) => ({ label: el.textContent?.trim() ?? "", box: box(el) }));
    const overlap = (a, b) =>
      a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;
    return {
      rowWidth: box(row).width,
      panelWidth: p.width,
      panelRight: p.right,
      panelRow: getComputedStyle(panel).gridRowStart,
      panelVariant: panel.dataset.variant ?? "",
      panelBelowToggle: p.top >= t.bottom - 1,
      toggleColumn: getComputedStyle(toggle).gridColumnStart,
      actionRight: box(action).right,
      buttonsOverlap: boxes.some((a, i) => boxes.slice(i + 1).some((b) => overlap(a.box, b.box))),
      buttons: boxes,
    };
  })()`);
}

function assertPluginRowDetails(layout: PluginRowDetailsLayout, width: number): void {
  assert.equal(layout.panelVariant, "confirmation");
  assert.ok(layout.panelWidth >= 200, `${String(width)}px: plugin panel width ${String(layout.panelWidth)}px`);
  assert.ok(layout.panelWidth >= layout.rowWidth - 2, `${String(width)}px: plugin panel spans the row`);
  assert.equal(layout.panelBelowToggle, true, `${String(width)}px: plugin panel sits below the toggle`);
  assert.equal(layout.panelRow, width > 740 ? "2" : "4", `${String(width)}px: plugin panel row`);
  assert.equal(layout.toggleColumn, width > 740 ? "5" : "2", `${String(width)}px: switch column`);
  assert.equal(layout.buttons.length, 2, `${String(width)}px: confirmation buttons`);
  assert.equal(layout.buttonsOverlap, false, `${String(width)}px: confirmation buttons overlap`);
  const cancel = layout.buttons.find((button) => button.label === "Cancel")?.box;
  const disable = layout.buttons.find((button) => button.label === "Disable")?.box;
  assert.ok(cancel && disable, `${String(width)}px: confirmation buttons present`);
  if (width > 740) {
    assert.ok(Math.abs(cancel.top - disable.top) <= 1, `${String(width)}px: buttons share a row`);
    assert.ok(cancel.right <= disable.left, `${String(width)}px: cancel precedes disable`);
    assert.ok(layout.panelRight - layout.actionRight <= 20, `${String(width)}px: actions align right`);
  } else {
    assert.ok(disable.bottom <= cancel.top + 1, `${String(width)}px: disable sits above cancel`);
    assert.ok(disable.height >= 43.5 && cancel.height >= 43.5, `${String(width)}px: 44px button height`);
    assert.ok(disable.width >= layout.panelWidth - 32, `${String(width)}px: actions fill the panel`);
  }
}

const requirementWrite = defineEntityTestOperation(ops.requirement.create.name, graphRow);

async function verifyPluginSwitch(page: CdpPage, server: Awaited<ReturnType<typeof startMemoryWebServer>>) {
  const row = rowSelector("requirement");
  const control = select(`${row} [role="switch"]`);
  const button = (label: string) =>
    `[...${select(row)}.querySelectorAll("button")].find((el) => el.textContent === ${JSON.stringify(label)})`;
  const entity = await browserWorkspaceCalls(server)(requirementWrite, {
    requestId: "catalog-retention",
    identifier: "REQ-TEST",
    statement: "Kept record",
  });
  assert.equal(entity.outcome, "committed");
  await assertRetentionNotes(page, 0);
  await clickCenter(page, control);
  await page.waitFor(`Boolean(${button("Cancel")})`);
  assert.match(await page.evalJs<string>(`${select(row)}.textContent`), /records and relationships are kept/);
  await assertRetentionNotes(page, 1);
  for (const width of [1280, 1440, 390]) {
    assertPluginRowDetails(await measurePluginRowDetails(page, select(row), width), width);
  }
  await page.setViewport(1179, 900);
  await clickCenter(page, button("Cancel"));
  assert.equal(await page.evalJs(`${control}.getAttribute("aria-checked")`), "true");
  await assertRetentionNotes(page, 0);
  await clickCenter(page, control);
  await clickCenter(page, button("Disable"));
  await page.waitFor(`!${select(row)}`);
  await assert.rejects(() => browserWorkspaceCalls(server)(ops.requirement.list, {}));
  await reenableRequirement(page, server, control);
}

async function reenableRequirement(
  page: CdpPage,
  server: Awaited<ReturnType<typeof startMemoryWebServer>>,
  control: string,
): Promise<void> {
  await page.waitFor(`Boolean(document.querySelector(".cat-page input[type=search]"))`);
  await page.evalJs(`(() => {
    const input = document.querySelector(".cat-page input[type=search]");
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "requirement");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await page.waitFor(`${control}?.getAttribute("aria-checked") === "false"`);
  await clickCenter(page, select('[data-testid="catalog-status-available"]'));
  await page.waitFor(`${select('[data-testid="catalog-status-available"]')}?.getAttribute("data-state") === "active"`);
  await clickCenter(page, control);
  await page.waitFor(`${control}?.getAttribute("aria-checked") === "true"`);
  const records = JSON.stringify(await browserWorkspaceCalls(server)(ops.requirement.list, {}));
  assert.match(records, /REQ-TEST/);
}

void test(
  "browser regression: #catalog responsive layout, filter persistence, and full type page",
  { timeout: 90_000 },
  async () => {
    const server = await startMemoryWebServer();
    const page = await launchCdpPage();
    try {
      await browserWorkspaceCalls(server)(ops.create, {
        name: "Catalog Test",
        template: "product-management",
        contentLanguage: "ru",
      });
      await browserWorkspaceCalls(server)(ops.updatePlugins, { enable: ["person", "domain", "database", "table"] });
      await verifyDesktopCatalog(page, server.url);
      await page.navigate(`${server.url}/#catalog`);
      await page.waitFor(`Boolean(${select(rowSelector("requirement"))})`);
      await verifyServiceFilter(page);
      await verifyPluginSwitch(page, server);
      await verifyMobileCatalog(page, server.url);
      await verifyServiceFilter(page);
      await page.evalJs(`(async () => {
        const { localization } = await import("/platform/madarch-contract-i18n.js");
        localization().select("ru");
        document.documentElement.dataset.theme = "dark";
      })()`);
      await page.waitFor(`document.querySelector(".cat-page h1")?.textContent === "Каталог сущностей"`);
      await page.waitFor(`Boolean(${select(rowSelector("requirement"))})`);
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
