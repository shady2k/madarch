import { graphRow } from "../packages/contracts/graph/src/index.ts";
import { defineEntityTestOperation } from "../test-support/entity-test-operations.ts";
import { browserWorkspaceCalls, browserWorkspaceOps } from "../test-support/browser-workspace-operations.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { launchCdpPage, startMemoryWebServer, type CdpPage } from "./ui-browser-cdp.test.ts";

async function click(page: CdpPage, selector: string): Promise<void> {
  const point = await page.evalJs<{ x: number; y: number }>(`(async () => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) throw new Error("clickable element not found: " + ${JSON.stringify(selector)});
    const dialog = el.closest("[role='dialog']");
    if (dialog) void getComputedStyle(dialog).transform;
    const anims = [...el.getAnimations(), ...(dialog?.getAnimations() ?? [])];
    await Promise.all(anims.map((a) => a.finished.catch(() => {})));
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const rect = el.getBoundingClientRect();
    return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
  })()`);
  await page.clickPoint(point.x, point.y);
}

async function checkAboutView(page: CdpPage, id: string): Promise<void> {
  const trigger = `[data-testid="${id}"]`;
  await click(page, trigger);
  await click(page, `[data-testid="${id}-__about__"]`);
  await page.waitFor(`Boolean(document.querySelector("[data-testid='about-view-panel']"))`);
  await click(page, "[role='dialog'] button[aria-label]");
  await page.waitFor(`!document.querySelector("[role='dialog']")`);
  assert.equal(await page.evalJs("document.body.style.pointerEvents"), "");
  await page.waitFor(`document.activeElement === document.querySelector(${JSON.stringify(trigger)})`);
}

const createTask = defineEntityTestOperation("task.create", graphRow);

async function seedTasks(server: Awaited<ReturnType<typeof startMemoryWebServer>>): Promise<void> {
  const call = browserWorkspaceCalls(server);
  await call(browserWorkspaceOps.create, { name: "Collection Test", template: "product-management", language: "ru" });
  const causeId = (
    await call(browserWorkspaceOps.requirement.create, {
      requestId: "task-cause",
      identifier: "FR-TASK-CAUSE",
      statement: "Task fixture requirement",
    })
  ).value.entity.id;
  for (const status of ["todo", "in_progress", "in_review", "blocked", "done"]) {
    await call(createTask, {
      causeId,
      requestId: `collection-${status}`,
      title: status === "done" ? "Ship release" : "Improve webhook retries and task interface localization",
      tracker: "local",
      externalKey: `TASK-${status}`,
      status,
    });
  }
}

interface CollectionLayout {
  compact: boolean;
  hasTabs: boolean;
  hasFacetChips: boolean;
  hasOverflow: boolean;
  headings: string[];
  columnHeights: number[];
  cardHeights: number[];
  firstRecordVisible: boolean;
  wordsWrap: boolean;
}

async function checkLayout(page: CdpPage, desktop: boolean): Promise<void> {
  const layout = await page.evalJs<CollectionLayout>(`(() => {
    const view = document.querySelector(".ui-collection-view");
    const board = view.querySelector("[data-testid='collection-board']");
    const record = board?.querySelector(".ui-card button") ?? view.querySelector("[data-testid='mobile-record-row']");
    const header = view.querySelector("header");
    const toolbar = view.querySelector("[data-testid='collection-toolbar']");
    return {
      compact: toolbar.getBoundingClientRect().bottom - header.getBoundingClientRect().top <= 100,
      hasTabs: Boolean(view.querySelector("[role='tab']")),
      hasFacetChips: Boolean(view.querySelector(".ui-filter-bar")),
      hasOverflow: document.documentElement.scrollWidth > innerWidth ||
        Boolean(board && board.scrollWidth > board.clientWidth),
      headings: [...(board?.querySelectorAll("h3") ?? [])].map((h) => h.textContent),
      cardHeights: [...(board?.querySelectorAll(".ui-card") ?? [])].map((el) => el.getBoundingClientRect().height),
      columnHeights: [...(board?.children ?? [])].map((el) => el.getBoundingClientRect().height),
      firstRecordVisible: record.getBoundingClientRect().bottom < innerHeight,
      wordsWrap: !board || (getComputedStyle(record).wordBreak !== "break-all" &&
        getComputedStyle(record).overflowWrap === "anywhere"),
    };
  })()`);
  assert.ok(layout.compact && layout.firstRecordVisible);
  assert.ok(!layout.hasTabs && !layout.hasFacetChips && !layout.hasOverflow);
  assert.ok(layout.wordsWrap);
  if (desktop) {
    assert.equal(layout.headings.length, 5);
    assert.ok(layout.headings.every((title) => title.endsWith(" · 1")));
    assert.equal(new Set(layout.columnHeights).size, 1);
    assert.equal(new Set(layout.cardHeights).size, 1, JSON.stringify(layout.cardHeights));
  }
}

async function checkGrouping(page: CdpPage): Promise<void> {
  await click(page, "[data-testid='collection-group-by']");
  await page.waitFor(`Boolean(document.querySelector("[data-testid='collection-group-by-priority']"))`);
  await click(page, "[data-testid='collection-group-by-priority']");
  await page.waitFor(`new URLSearchParams(location.hash.split("?")[1]).get("column") === "priority"`);
  assert.equal(await page.evalJs(`Boolean(document.querySelector("[role='dialog'] .ui-filter-bar"))`), true);
  await click(page, "[data-testid='collection-group-by']");
  await page.waitFor(`Boolean(document.querySelector("[data-testid='collection-group-by-status']"))`);
  await click(page, "[data-testid='collection-group-by-status']");
  await page.waitFor(`new URLSearchParams(location.hash.split("?")[1]).get("column") === "status"`);
}

async function verifyCollection(page: CdpPage, url: string, desktop: boolean): Promise<void> {
  await page.setViewport(desktop ? 1440 : 390, desktop ? 900 : 844);
  await page.navigate("about:blank");
  await page.navigate(`${url}/#collection/task.list?view=${desktop ? "board" : "list"}`);
  const record = desktop ? "[data-testid='collection-board'] .ui-card button" : "[data-testid='mobile-record-row']";
  await page.waitFor(`Boolean(document.querySelector(${JSON.stringify(record)}))`);
  for (const theme of ["light", "dark"]) {
    await page.evalJs(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}`);
    await checkLayout(page, desktop);
    await checkAboutView(page, "view-menu");
    await click(page, "[data-testid='mobile-filters-trigger']");
    await page.waitFor(`Boolean(document.querySelector("[role='dialog'] .ui-filter-bar"))`);
    if (desktop) await checkGrouping(page);
    await click(page, "[role='dialog'] button[aria-label]");
    await page.waitFor(`!document.querySelector("[role='dialog']")`);
  }
}

void test(
  "browser regression: compact collection layout and usable controls after closing About view",
  { timeout: 60_000 },
  async () => {
    const server = await startMemoryWebServer();
    const page = await launchCdpPage();
    try {
      await seedTasks(server);
      await verifyCollection(page, server.url, true);
      await verifyCollection(page, server.url, false);
    } finally {
      await page.close();
      await server.stop();
    }
  },
);
