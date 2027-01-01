import { z } from "zod";
import { graphRow } from "../packages/contracts/graph/src/index.ts";
import { defineEntityTestOperation } from "../test-support/entity-test-operations.ts";
import { browserWorkspaceCalls, browserWorkspaceOps } from "../test-support/browser-workspace-operations.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { launchCdpPage, startMemoryWebServer, type CdpPage } from "./ui-browser-cdp.test.ts";

const byTestId = (id: string) => `document.querySelector('[data-testid="${id}"]')`;

const createAdr = defineEntityTestOperation("adr.create", graphRow);
const ensureDefaults = defineEntityTestOperation(
  "data-query.ensure-defaults",
  z.object({
    queries: z.array(z.object({ id: z.string(), owner: z.string() })),
  }),
);

async function click(page: CdpPage, id: string): Promise<void> {
  await page.waitFor(`Boolean(${byTestId(id)})`);
  const point = await page.evalJs<{ x: number; y: number }>(`(() => {
    const element = ${byTestId(id)};
    element.scrollIntoView({ block: "nearest" });
    const bounds = element.getBoundingClientRect();
    return { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
  })()`);
  await page.clickPoint(point.x, point.y);
}

async function waitForRecord(page: CdpPage, width: number): Promise<void> {
  const record = width === 390 ? byTestId("mobile-record-row") : 'document.querySelector("tbody")';
  await page
    .waitFor(`${record}?.textContent.includes("A readable architecture title")`)
    .catch(async (error: unknown) => {
      const state = await page.evalJs<string>("document.querySelector('main')?.innerText.slice(0, 500)");
      throw new Error(`ADR list at ${String(width)} px: ${state}`, { cause: error });
    });
}

async function checkList(page: CdpPage, width: number): Promise<void> {
  await page.setViewport(width, 900);
  await waitForRecord(page, width);
  const snapshot = await page.evalJs<{
    tools: string[];
    hasFallbackIcons: boolean;
    narrowSearchRow: boolean;
    overflow: boolean;
    duplicateCount: boolean;
    workspaceTabs: string[];
  }>(`(() => {
    const tools = document.querySelector('[data-testid="view-tools"]');
    const search = tools.querySelector('input').getBoundingClientRect();
    const count = tools.querySelector('[data-testid="view-count"]').getBoundingClientRect();
    const commands = [...tools.querySelectorAll('button')];
    const iconHolders = document.querySelectorAll('.ui-collection-view [data-icon]');
    return {
      tools: commands.map((button) => button.dataset.testid),
      hasFallbackIcons: [...iconHolders].some((icon) => icon.classList.contains('lucide-circle')),
      narrowSearchRow: count.top >= search.top && count.bottom <= search.bottom &&
        commands.every((button) => button.getBoundingClientRect().top >= search.bottom),
      overflow: document.documentElement.scrollWidth > innerWidth,
      duplicateCount: /2 records/.test(document.querySelector('.ui-collection-view').textContent),
      workspaceTabs: [...document.querySelectorAll('#workspace header [role="tab"]')].map((tab) => tab.textContent.trim()),
    };
  })()`);
  assert.deepEqual(
    snapshot.tools,
    ["filters", "sort", "group", "columns", "view"].map((id) => `view-tool-${id}`),
  );
  assert.equal(snapshot.hasFallbackIcons, false);
  assert.equal(snapshot.overflow, false);
  assert.equal(snapshot.duplicateCount, false);
  assert.deepEqual(snapshot.workspaceTabs, ["Records", "About type"]);
  if (width === 390) assert.equal(snapshot.narrowSearchRow, true);
}

async function seedAdrs(server: Awaited<ReturnType<typeof startMemoryWebServer>>): Promise<string> {
  await browserWorkspaceCalls(server)(browserWorkspaceOps.create, {
    name: "ADR list",
    template: "product-management",
    contentLanguage: "ru",
    plugins: ["adr"],
  });
  for (const [id, title, status] of [
    ["adr-0008", "A readable architecture title", "accepted"],
    ["adr-0009", "A second architecture title", "proposed"],
  ] as const) {
    await browserWorkspaceCalls(server)(createAdr, {
      id,
      requestId: id,
      identifier: id.toUpperCase(),
      title,
      status,
      context: "Context",
      decision: "Decision",
    });
  }
  const defaults = await browserWorkspaceCalls(server)(ensureDefaults, {});
  const queries = defaults.queries;
  const query = queries.find(({ owner }) => owner === "adr");
  assert.ok(query);
  return query.id;
}

void test(
  "ADR list exposes all five tools and uses entity titles on desktop and mobile",
  { timeout: 90_000 },
  async () => {
    const server = await startMemoryWebServer();
    const page = await launchCdpPage();
    try {
      const queryId = await seedAdrs(server);
      await page.navigate(`${server.url}/#object/view.query/${encodeURIComponent(queryId)}`);
      await checkList(page, 1440);
      await checkList(page, 390);
      await page.setViewport(1440, 900);
      await click(page, "view-tool-group");
      await click(page, "group-field");
      await click(page, "group-field-status");
      await page.waitFor(
        `[...document.querySelectorAll('tbody td[colspan]')].some((cell) => /accepted|принято/i.test(cell.textContent ?? ''))`,
      );
      await page.evalJs(
        `document.querySelector('[data-testid="view-display-switcher"] [data-tab-id="board"]')?.click()`,
      );
      await page.waitFor(`Boolean(${byTestId("collection-board")})`);
    } finally {
      await page.close();
      await server.stop();
    }
  },
);
