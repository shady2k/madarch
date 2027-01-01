import { folderOperation } from "../test-support/onboarding-test-operations.ts";
import { browserWorkspaceCalls, browserWorkspaceOps } from "../test-support/browser-workspace-operations.ts";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, parse, sep } from "node:path";
import { test } from "node:test";
import { launchCdpPage, startMemoryWebServer, type CdpPage } from "./ui-browser-cdp.test.ts";

type MemoryServer = Awaited<ReturnType<typeof startMemoryWebServer>>;

const TYPE_TRIGGER = "main form button[aria-label^='Тип источника']";

async function measureTypeTrigger(page: CdpPage, url: string, width: number, height: number) {
  await page.setViewport(width, height);
  await page.navigate(`${url}/#sources/connect`);
  await page.waitFor(
    `document.querySelector(${JSON.stringify(TYPE_TRIGGER)})?.getAttribute("aria-label") === "Тип источника: Git-репозиторий"`,
  );
  await page.evalJs(`new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))`);
  const metrics = await page.evalJs<{
    height: number;
    left: number;
    right: number;
    clientWidth: number;
    scrollWidth: number;
    ariaLabel: string;
    viewportOverflow: boolean;
  }>(`(() => {
    const trigger = document.querySelector(${JSON.stringify(TYPE_TRIGGER)});
    if (!trigger) throw new Error("missing source type trigger");
    const rect = trigger.getBoundingClientRect();
    const label = trigger.querySelector("span");
    return {
      height: Math.round(rect.height),
      left: rect.left,
      right: rect.right,
      clientWidth: label?.clientWidth ?? 0,
      scrollWidth: label?.scrollWidth ?? 0,
      ariaLabel: trigger.getAttribute("aria-label") ?? "",
      viewportOverflow: document.documentElement.scrollWidth > innerWidth + 1,
    };
  })()`);
  assert.equal(metrics.height, 32, `${String(width)}px: source type control stays 32px high`);
  assert.equal(metrics.viewportOverflow, false, `${String(width)}px: no horizontal overflow`);
  assert.ok(metrics.left >= 0 && metrics.right <= width + 1, `${String(width)}px: source type control fits viewport`);
  assert.equal(metrics.ariaLabel, "Тип источника: Git-репозиторий");
  assert.ok(
    metrics.scrollWidth <= metrics.clientWidth + 1,
    `${String(width)}px: selected source type is truncated (${String(metrics.scrollWidth)} > ${String(metrics.clientWidth)})`,
  );
}

type ConnectActionsMetrics = {
  display: string;
  wrap: string;
  columnGap: number;
  rowGap: number;
  overflow: boolean;
  primary: { left: number; right: number; top: number; bottom: number; width: number };
  cancel: { left: number; right: number; top: number; bottom: number; width: number };
  actionsWidth: number;
  adjacentGap: number;
  submitType: string;
};

const CONNECT_ACTIONS_SCRIPT = `(() => {
  const form = document.querySelector('form[aria-label="Подключить источник"]');
  const actions = form?.querySelector(".ui-form-actions");
  const buttons = actions ? [...actions.querySelectorAll(".ui-button")] : [];
  const primary = buttons.find((button) => button.getAttribute("type") === "submit");
  const cancel = buttons.find((button) => button.textContent?.trim() === "Отмена");
  if (!form || !actions || !primary || !cancel) throw new Error("missing ConnectForm actions");
  const style = getComputedStyle(actions);
  const a = actions.getBoundingClientRect();
  const p = primary.getBoundingClientRect();
  const c = cancel.getBoundingClientRect();
  const probe = document.createElement("div");
  probe.style.cssText = "position:fixed;left:-9999px;top:0;white-space:nowrap;visibility:hidden";
  const first = primary.cloneNode(true);
  const second = cancel.cloneNode(true);
  probe.append(first, second);
  document.body.append(probe);
  const firstRect = first.getBoundingClientRect();
  const secondRect = second.getBoundingClientRect();
  const adjacentGap = secondRect.left - firstRect.right;
  probe.remove();
  const rect = (el) => ({ left: el.left, right: el.right, top: el.top, bottom: el.bottom, width: el.width });
  return {
    display: style.display,
    wrap: style.flexWrap,
    columnGap: parseFloat(style.columnGap),
    rowGap: parseFloat(style.rowGap),
    overflow: document.documentElement.scrollWidth > innerWidth + 1,
    primary: rect(p),
    cancel: rect(c),
    actionsWidth: a.width,
    adjacentGap,
    submitType: primary.getAttribute("type") ?? "",
  };
})()`;

async function readConnectActions(page: CdpPage, url: string, width: number, height: number) {
  await page.setViewport(width, height);
  await page.navigate(`${url}/#sources/connect`);
  await page.waitFor(`Boolean(document.querySelector('form[aria-label="Подключить источник"] .ui-form-actions'))`);
  await page.evalJs(`new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))`);
  return page.evalJs<ConnectActionsMetrics>(CONNECT_ACTIONS_SCRIPT);
}

function assertConnectActions(metrics: ConnectActionsMetrics, width: number): void {
  assert.equal(metrics.display, "flex");
  assert.equal(metrics.wrap, "wrap");
  assert.equal(metrics.submitType, "submit");
  assert.ok(metrics.columnGap >= 7.9, `${String(width)}px: action column gap >= 8px`);
  assert.ok(metrics.rowGap >= 7.9, `${String(width)}px: action row gap >= 8px`);
  assert.ok(metrics.adjacentGap >= 7.9, `${String(width)}px: adjacent ui.button gap >= 8px`);
  assert.equal(metrics.overflow, false, `${String(width)}px: no horizontal overflow`);
  if (width > 440) {
    assert.ok(Math.abs(metrics.primary.top - metrics.cancel.top) <= 2, `${String(width)}px: actions share a row`);
    assert.ok(
      metrics.primary.left >= metrics.cancel.right + 7.9,
      `${String(width)}px: primary action sits right of cancel with a gap`,
    );
    return;
  }
  assert.ok(metrics.primary.top < metrics.cancel.top, `${String(width)}px: primary action comes first`);
  assert.ok(metrics.cancel.top >= metrics.primary.bottom + 7.9, `${String(width)}px: stacked actions keep a gap`);
  assert.ok(
    Math.abs(metrics.primary.width - metrics.cancel.width) <= 2,
    `${String(width)}px: stacked actions keep one width`,
  );
  assert.ok(metrics.primary.width >= metrics.actionsWidth - 2, `${String(width)}px: stacked actions fill the row`);
}

async function measureConnectActions(page: CdpPage, url: string, width: number, height: number) {
  assertConnectActions(await readConnectActions(page, url, width, height), width);
}

async function openRuSources(page: CdpPage, server: MemoryServer): Promise<void> {
  await page.navigate(server.url);
  await page.waitFor(`location.origin === ${JSON.stringify(server.url)}`);
  await page.evalJs('localStorage.setItem("madarch.language", "ru")');
}

async function createWorkspace(server: MemoryServer): Promise<void> {
  await browserWorkspaceCalls(server)(browserWorkspaceOps.create, {
    name: "Source Connect Test",
    template: "product-management",
    contentLanguage: "ru",
  });
}

const PICKER_TRIGGER = '[data-testid="source-folder-picker-trigger"]';
const PICKER_CURRENT = '[data-testid="source-folder-current"]';
const PICKER_UP = '[data-testid="source-folder-up"]';
const PICKER_SELECT = '[data-testid="source-folder-select"]';
const FOLDER_ITEM = '[data-testid="source-folder-item"]';

async function currentFolderText(page: CdpPage): Promise<string> {
  return page.evalJs<string>(`document.querySelector(${JSON.stringify(PICKER_CURRENT)})?.textContent ?? ""`);
}

async function waitForFolder(page: CdpPage, expected: string): Promise<void> {
  await page.waitFor(
    `document.querySelector(${JSON.stringify(PICKER_CURRENT)})?.textContent === ${JSON.stringify(expected)}`,
  );
}

async function openFolderPicker(page: CdpPage, server: MemoryServer): Promise<void> {
  await openRuSources(page, server);
  await page.navigate(`${server.url}/#sources/connect`);
  await page.waitFor(`Boolean(document.querySelector(${JSON.stringify(PICKER_TRIGGER)}))`);
  await page.evalJs(`document.querySelector(${JSON.stringify(PICKER_TRIGGER)}).click()`);
  await page.waitFor(`Boolean(document.querySelector('[data-testid="source-folder-picker"]'))`);
  await page.waitFor(`Boolean(document.querySelector(${JSON.stringify(PICKER_CURRENT)}))`);
}

async function clickFolderItem(page: CdpPage, label: string): Promise<void> {
  await page.waitFor(
    `[...document.querySelectorAll(${JSON.stringify(FOLDER_ITEM)})].some((el) => el.textContent === ${JSON.stringify(label)})`,
  );
  const missing = await page.evalJs<string>(`(() => {
    const item = [...document.querySelectorAll(${JSON.stringify(FOLDER_ITEM)})].find((el) => el.textContent === ${JSON.stringify(label)});
    if (!item) return "missing";
    item.click();
    return "";
  })()`);
  assert.equal(missing, "", `missing folder item: ${label}`);
}

async function chooseFolder(page: CdpPage, folder: string): Promise<void> {
  await page.evalJs(`document.querySelector(${JSON.stringify(PICKER_SELECT)}).click()`);
  await page.waitFor(`document.querySelector('[data-testid="source-folder-picker"]') === null`);
  assert.equal(
    await page.evalJs<string>(`document.querySelector('[data-testid="source-location"]')?.value ?? ""`),
    folder,
  );
}

async function walkToRoot(page: CdpPage, start: string): Promise<string> {
  const root = parse(start).root;
  let current = start;
  while (current !== root) {
    const parent = dirname(current);
    await page.evalJs(`document.querySelector(${JSON.stringify(PICKER_UP)}).click()`);
    await waitForFolder(page, parent);
    current = parent;
  }
  assert.equal(await page.evalJs(`Boolean(document.querySelector(${JSON.stringify(PICKER_UP)}))`), false);
  return root;
}

void test(
  "source folder picker lists home and walks to root without configured roots",
  { timeout: 90_000 },
  async () => {
    const folder = mkdtempSync(join(tmpdir(), "madarch-picker-unrestricted-"));
    mkdirSync(join(folder, "nested"));
    const server = await startMemoryWebServer({ MADARCH_SOURCE_LOCAL_ROOTS: "" });
    const page = await launchCdpPage();
    try {
      await createWorkspace(server);
      await openFolderPicker(page, server);
      const home = realpathSync(homedir());
      await waitForFolder(page, home);
      const root = await walkToRoot(page, home);
      const canonicalFolder = realpathSync(folder);
      let current = root;
      for (const segment of canonicalFolder.slice(root.length).split(sep).filter(Boolean)) {
        await clickFolderItem(page, segment);
        current = join(current, segment);
        await waitForFolder(page, current);
      }
      await chooseFolder(page, canonicalFolder);
    } finally {
      await page.close();
      await server.stop();
      rmSync(folder, { recursive: true, force: true });
    }
  },
);

void test(
  "source folder picker stays inside configured roots and navigates up only to them",
  { timeout: 90_000 },
  async () => {
    const base = mkdtempSync(join(tmpdir(), "madarch-picker-rooted-"));
    const root = join(base, "allowed");
    const child = join(root, "child");
    mkdirSync(child, { recursive: true });
    mkdirSync(join(base, "outside"));
    const server = await startMemoryWebServer({ MADARCH_SOURCE_LOCAL_ROOTS: root });
    const page = await launchCdpPage();
    try {
      await createWorkspace(server);
      await openFolderPicker(page, server);
      assert.equal(await currentFolderText(page), "Разрешённые папки сервера");
      const canonicalRoot = realpathSync(root);
      const canonicalChild = realpathSync(child);
      await clickFolderItem(page, canonicalRoot);
      await waitForFolder(page, canonicalRoot);
      assert.equal(await page.evalJs(`Boolean(document.querySelector(${JSON.stringify(PICKER_UP)}))`), false);
      await clickFolderItem(page, "child");
      await waitForFolder(page, canonicalChild);
      await page.evalJs(`document.querySelector(${JSON.stringify(PICKER_UP)}).click()`);
      await waitForFolder(page, canonicalRoot);
      await clickFolderItem(page, "child");
      await waitForFolder(page, canonicalChild);
      await chooseFolder(page, canonicalChild);
      const outside = await server.invoke(folderOperation.name, { path: join(base, "outside") }).catch(() => null);
      assert.equal(outside, null);
    } finally {
      await page.close();
      await server.stop();
      rmSync(base, { recursive: true, force: true });
    }
  },
);

type PickerLayoutMetrics = {
  crumbText: string;
  separators: string[];
  actions: { left: number; right: number; width: number };
  buttons: Array<{ text: string; left: number; right: number; width: number }>;
  viewportOverflow: boolean;
};

const PICKER_LAYOUT_SCRIPT = `(() => {
  const trail = document.querySelector('.sf-nav .ui-breadcrumb');
  const actions = document.querySelector('.sf-footer-actions');
  if (!trail || !actions) throw new Error('missing picker chrome');
  const rect = (el) => {
    const box = el.getBoundingClientRect();
    return { left: box.left, right: box.right, width: box.width };
  };
  return {
    crumbText: trail.textContent ?? '',
    separators: [...trail.querySelectorAll('li[role="presentation"]')].map((item) => item.textContent ?? ''),
    actions: rect(actions),
    buttons: [...actions.querySelectorAll('.ui-button')].map((button) => ({
      text: button.textContent?.trim() ?? '',
      ...rect(button),
    })),
    viewportOverflow: document.documentElement.scrollWidth > innerWidth + 1,
  };
})()`;

async function measurePickerLayout(page: CdpPage, server: MemoryServer, width: number, height: number) {
  await page.setViewport(width, height);
  await page.navigate(`${server.url}/#sources/connect`);
  await page.waitFor(`Boolean(document.querySelector(${JSON.stringify(PICKER_TRIGGER)}))`);
  await page.evalJs(`document.querySelector(${JSON.stringify(PICKER_TRIGGER)}).click()`);
  await page.waitFor(`Boolean(document.querySelector('[data-testid="source-folder-picker"]'))`);
  await page.waitFor(`Boolean(document.querySelector(${JSON.stringify(PICKER_CURRENT)}))`);
  await page.waitFor(`Boolean(document.querySelector('.sf-nav .ui-breadcrumb'))`);
  await page.waitFor(`document.querySelectorAll('.sf-footer-actions .ui-button').length === 2`);
  await page.evalJs(`new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))`);
  const metrics = await page.evalJs<PickerLayoutMetrics>(PICKER_LAYOUT_SCRIPT);
  await page.evalJs(`document.querySelector(${JSON.stringify(PICKER_SELECT)}).click()`);
  await page.waitFor(`document.querySelector('[data-testid="source-folder-picker"]') === null`);
  return metrics;
}

function assertPickerCrumbs(metrics: PickerLayoutMetrics, width: number): void {
  assert.equal(
    metrics.crumbText.includes("//"),
    false,
    `${String(width)}px: single slash in crumbs (${metrics.crumbText})`,
  );
}

function assertDesktopPicker(desktop: PickerLayoutMetrics): void {
  assertPickerCrumbs(desktop, 1440);
  assert.equal(desktop.crumbText.startsWith("/"), true, "desktop: crumbs start with the root crumb");
  assert.equal(
    desktop.separators.length,
    desktop.crumbText.split("/").length - 2,
    `desktop: one separator per segment after root (${desktop.separators.join(" ")})`,
  );
}

function assertMobilePicker(mobile: PickerLayoutMetrics): void {
  assertPickerCrumbs(mobile, 390);
  assert.deepEqual(
    mobile.buttons.map((button) => button.text),
    ["Отмена", "Выбрать эту папку"],
    "mobile: footer keeps cancel then select order",
  );
  const [cancelButton, selectButton] = mobile.buttons;
  assert.ok(cancelButton, "mobile: footer has the cancel button");
  assert.ok(selectButton, "mobile: footer has the select button");
  assert.ok(
    Math.abs(cancelButton.width - selectButton.width) <= 1,
    `mobile: footer buttons share equal width (${String(cancelButton.width)} vs ${String(selectButton.width)})`,
  );
  assert.ok(
    Math.abs(cancelButton.left - mobile.actions.left) <= 1,
    `mobile: first button starts at footer actions edge (${String(cancelButton.left)} vs ${String(mobile.actions.left)})`,
  );
  assert.ok(
    Math.abs(selectButton.right - mobile.actions.right) <= 1,
    `mobile: select button ends at footer actions edge (${String(selectButton.right)} vs ${String(mobile.actions.right)})`,
  );
  assert.equal(mobile.viewportOverflow, false, "mobile: no horizontal overflow");
}

void test(
  "source folder picker keeps single-slash crumbs and equal mobile footer buttons",
  { timeout: 90_000 },
  async () => {
    const server = await startMemoryWebServer();
    const page = await launchCdpPage();
    try {
      await createWorkspace(server);
      await openRuSources(page, server);
      assertDesktopPicker(await measurePickerLayout(page, server, 1440, 900));
      assertMobilePicker(await measurePickerLayout(page, server, 390, 844));
    } finally {
      await page.close();
      await server.stop();
    }
  },
);

void test(
  "source connect keeps the selected source type complete on desktop and mobile",
  { timeout: 90_000 },
  async () => {
    const server = await startMemoryWebServer();
    const page = await launchCdpPage();
    try {
      await browserWorkspaceCalls(server)(browserWorkspaceOps.create, {
        name: "Source Connect Test",
        template: "product-management",
        contentLanguage: "ru",
      });
      await openRuSources(page, server);
      await measureTypeTrigger(page, server.url, 1440, 900);
      await measureConnectActions(page, server.url, 1440, 900);
      await measureTypeTrigger(page, server.url, 390, 844);
      await measureConnectActions(page, server.url, 390, 844);
    } finally {
      await page.close();
      await server.stop();
    }
  },
);
