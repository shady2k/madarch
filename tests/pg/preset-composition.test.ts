import { browserAutomationOps } from "../../test-support/browser-workspace-operations.ts";
import { browserWorkspaceCalls, browserWorkspaceOps as ops } from "../../test-support/browser-workspace-operations.ts";
import assert from "node:assert/strict";
import { graphRow } from "../../packages/contracts/graph/src/index.ts";
import { graphOperationsClient } from "../../packages/contracts/graph/src/operations.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { launchCdpPage, startBrowserServer } from "../ui-browser-cdp.test.ts";
import { createWorkspaceSettings, migrateWorkspaceSettings } from "../../plugins/storage/workspace/src/index.ts";
import { NO_ABORT, PG_URL, withStorage } from "./pg-helpers.ts";

void test("workspace recipes isolate operations and retain task identity and view after re-enable", async () => {
  const server = await startBrowserServer(PG_URL);
  const call = server.invoke.bind(server);
  try {
    await call("workspace.create", { name: "Empty" });
    await assert.rejects(() => call("task.list", {}), /404/);
    await assert.rejects(() => call("document.list", {}), /404/);
    await call("workspace.create", { name: "Knowledge", plugins: ["document", "glossary-term"] });
    await call("document.list", {});
    await call("glossary-term.list", {});
    await assert.rejects(() => call("file.list", {}), /404/);
    await assert.rejects(() => call("task.list", {}), /404/);
    await call("workspace.create", { name: "Tracker", plugins: ["milestone", "task", "requirement"] });
    await call("milestone.list", {});
    await assert.rejects(() => call("document.list", {}), /404/);
    const causeId = (
      (await call("requirement.create", {
        requestId: "task-cause",
        identifier: "FR-TASK-CAUSE",
        statement: "Task fixture requirement",
      })) as { value: { entity: { id: string } } }
    ).value.entity.id;
    const id = "tsk-recipe-retained";
    await call("task.create", { causeId, requestId: "recipe-retained", id, title: "Kept after re-enable" });
    const view = { pages: ["catalog"], views: [{ operation: "task.list", view: "board" }] };
    await call("workspace.update-navigation", view);
    await call("workspace.update-plugins", { disable: ["milestone", "task"] });
    await assert.rejects(() => call("task.get", { id }), /404/);
    await call("workspace.update-plugins", { enable: ["milestone", "task"] });
    assert.match(JSON.stringify(await call("task.get", { id })), /Kept after re-enable/);
    assert.deepEqual((await call("workspace.navigation", {})).navigation, view);
  } finally {
    await server.stop();
  }
});

void test("tracker catalog loads directly at desktop and mobile sizes", { timeout: 40_000 }, async () => {
  const server = await startBrowserServer(PG_URL);
  const page = await launchCdpPage();
  try {
    await browserWorkspaceCalls(server)(ops.create, { name: "Tracker catalog", plugins: ["milestone", "task"] });
    await page.navigate(`${server.url}/#catalog`);
    await page.waitFor(`location.origin === ${JSON.stringify(server.url)}`);
    assert.equal(
      await page.evalJs(
        `fetch("/api/auth/local", {method: "POST", headers: {"content-type": "application/json"}, body: "{}"}).then(r => r.status)`,
      ),
      204,
    );
    await page.evalJs(`location.reload()`);
    for (const [width, height] of [
      [1440, 900],
      [390, 844],
    ] as const) {
      await page.setViewport(width, height);
      await page.waitFor(`Boolean(document.querySelector('[data-testid="catalog-row-task"]'))`);
      assert.equal(await page.evalJs(`Boolean(document.querySelector('[data-testid="catalog-row-block"]'))`), false);
    }
  } finally {
    await page.close();
    await server.stop();
  }
});

type TrackerPage = Awaited<ReturnType<typeof launchCdpPage>>;

async function openTracker(page: TrackerPage, url: string) {
  await page.navigate(`${url}/health`);
  await page.waitFor(`location.origin === ${JSON.stringify(url)}`);
  assert.equal(
    await page.evalJs(
      `fetch("/api/auth/local", {method: "POST", headers: {"content-type": "application/json"}, body: "{}"}).then(r => r.status)`,
    ),
    204,
  );
  await page.evalJs(
    `localStorage.setItem("madarch.language", "ru"); localStorage.setItem("madarch.color-theme", "dark")`,
  );
  await page.navigate(url);
  await page.waitFor(
    `document.documentElement.lang === "ru" && document.documentElement.dataset.theme === "dark" &&
    Boolean(document.querySelector("main .ui-home-view"))`,
    20_000,
  );
}

async function checkTrackerHome(page: TrackerPage, fixture: string) {
  await page.waitFor(`document.querySelector("main .ui-home-view")?.innerText.includes(${JSON.stringify(fixture)})`);
}

const viewports = [
  [1440, 900],
  [390, 844],
] as const;

async function trackerScreenshot(page: TrackerPage, name: string, width: number) {
  const dir = process.env.MADARCH_TEST_SCREENSHOTS;
  if (!dir) return;
  const sha = process.env.MADARCH_TEST_BUILD_SHA?.slice(0, 7);
  if (sha) assert.equal(await page.evalJs(`document.querySelector("[data-build-sha]")?.dataset.buildSha`), sha);
  await page.evalJs(
    `document.fonts.ready.then(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))))`,
  );
  await page.screenshot(join(dir, `tracker-${name}-${String(width)}.png`));
}

async function checkTrackerNavigation(page: TrackerPage, width: number) {
  const mobile = width === 390;
  const menu = 'document.querySelector("[data-testid=phone-menu]")';
  if (mobile) await page.evalJs(`${menu}.click()`);
  const nav = mobile ? '[role="dialog"] nav' : "aside#app-nav nav";
  const links = `[...document.querySelectorAll(${JSON.stringify(`${nav} a`)})].filter(a => a.getClientRects().length > 0)`;
  await page.waitFor(`${links}.some(a => a.textContent.includes("Дефекты"))`);
  assert.equal(await page.evalJs(`${links}.some(a => a.textContent.includes("Требования"))`), false);
  await trackerScreenshot(page, "navigation", width);
  await page.evalJs(`${links}.find(a => a.textContent.includes("Дефекты")).click()`);
  await page.waitFor(
    `document.querySelector("main")?.innerText.includes("Дефект для проверки навигации") && !document.querySelector("main .ui-home-view")`,
  );
}

async function checkTrackerPages(page: TrackerPage) {
  for (const [width, height] of viewports) {
    await page.setViewport(width, height);
    await page.evalJs(`location.hash = ""; void 0`);
    await checkTrackerHome(page, "Дефект для проверки навигации");
    await trackerScreenshot(page, "home", width);
    await checkTrackerNavigation(page, width);
    await page.evalJs(`location.hash = "#catalog"; void 0`);
    await page.waitFor(`Boolean(document.querySelector("[data-testid=catalog-row-defect]"))`);
    await trackerScreenshot(page, "catalog", width);
    await page.evalJs(`location.hash = "#settings?section=space"; void 0`);
    await page.waitFor(`(() => {
      const main = document.querySelector("main");
      return main?.innerText.includes("Трекер") && main.innerText.includes("Язык контента") &&
        main.innerText.includes("Часовой пояс пространства") &&
        [...main.querySelectorAll("input")].some(input => input.value === "Europe/Moscow" && input.getClientRects().length > 0);
    })()`);
    await trackerScreenshot(page, "settings", width);
    await page.evalJs(`location.hash = "#automations"; void 0`);
    await page.waitFor(`Boolean(document.querySelector('header a[href$="/fill-from-sources/run"]')) &&
      document.querySelector("main")?.innerText.includes("Заполнение из источников")`);
    await trackerScreenshot(page, "automations", width);
  }
}

async function checkTrackerOnboarding(page: TrackerPage, source: string) {
  await page.evalJs(`location.hash = "#onboarding"`);
  const input = `document.querySelector("[data-testid=onboarding-source-location]")`;
  const folder = `[...document.querySelectorAll("main label, main [role=radio]")].find(el => el.textContent.trim() === "Локальная папка")`;
  await page.waitFor(`Boolean(${input}) && Boolean(${folder})`);
  await page.evalJs(`(${folder}).click()`);
  await page.evalJs(
    `(() => { const input = ${input}; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, ${JSON.stringify(source)}); input.dispatchEvent(new Event("input", { bubbles: true })); })()`,
  );
  await page.evalJs(`(${input}).closest("form").querySelector("button[type=submit]").click()`);
  const fillNow = `[...document.querySelectorAll("main button")].find(el => el.textContent.trim() === "Заполнить сейчас")`;
  await page.waitFor(`Boolean((${fillNow}) && !(${fillNow}).disabled)`);
  if (process.env.MADARCH_TEST_SCREENSHOTS)
    for (const [width, height] of [
      [1440, 900],
      [390, 844],
    ] as const) {
      await page.setViewport(width, height);
      await page.screenshot(join(process.env.MADARCH_TEST_SCREENSHOTS, `connected-${String(width)}.png`));
    }
  await page.evalJs(`(${fillNow}).click()`);
  await page.waitFor(
    `location.hash.includes("/fill-from-sources/run?") && Boolean(document.querySelector("main form"))`,
  );
}

async function createTrackerDefect(server: Awaited<ReturnType<typeof startBrowserServer>>, key: string, name: string) {
  const graph = graphOperationsClient({
    invoke: (operation, input) => server.invoke(operation, graphRow.parse(input)),
  });
  const result = await graph.write({
    key,
    writes: [{ type: "defect", action: "create", input: { name, status: "open" } }],
  });
  assert.equal(result.outcome, "committed", JSON.stringify(result));
  assert.equal(result.written, true, JSON.stringify(result));
}

void test("tracker workspace exposes its navigation and Fill workflow", { timeout: 90_000 }, async () => {
  const source = mkdtempSync(join(tmpdir(), "tracker-source-"));
  const server = await startBrowserServer(
    PG_URL,
    { MADARCH_SOURCE_LOCAL_ROOTS: source },
    process.env.MADARCH_TEST_BINARY,
  );
  const page = await launchCdpPage();
  try {
    await browserWorkspaceCalls(server)(ops.create, {
      name: "Трекер",
      template: "tracker",
      contentLanguage: "ru",
      timeZone: "Europe/Moscow",
    });
    const { navigation } = await browserWorkspaceCalls(server)(ops.nullableNavigation, {});
    assert.match(JSON.stringify(navigation), /task\.list/);
    const rules = await browserWorkspaceCalls(server)(browserAutomationOps.rules, {});
    assert.match(JSON.stringify(rules.items), /fill-from-sources/);
    await openTracker(page, server.url);
    for (const [width, height] of viewports) {
      await page.setViewport(width, height);
      await trackerScreenshot(page, "empty", width);
    }
    await createTrackerDefect(server, "tracker-sidebar-defect", "Дефект для проверки навигации");
    await page.navigate(`${server.url}/?tracker=ready`);
    await checkTrackerPages(page);
    await checkTrackerOnboarding(page, source);
  } finally {
    await page.close();
    await server.stop();
    rmSync(source, { recursive: true, force: true });
  }
});

void test("versioned developer workspace opens Tracker views after migration", { timeout: 40_000 }, async () => {
  const id = `legacy-tracker-${crypto.randomUUID()}`;
  const stamp = new Date().toISOString();
  await withStorage("tracker_migration_fixture", 1, async (storage) => {
    await migrateWorkspaceSettings(storage);
    const created = await storage.transaction(NO_ABORT(), (tx) =>
      createWorkspaceSettings(tx, {
        id,
        name: "Прежнее пространство",
        template: "dev-workspace",
        compositionVersion: 1,
        plugins: [
          "dev-workspace",
          "graph",
          "statement",
          "block",
          "data-collection",
          "data-query",
          "saved-view",
          "task",
          "requirement",
          "adr",
          "diagram",
          "component",
          "service",
          "glossary-term",
        ],
        disabledPlugins: ["source.worktree"],
        createdAt: stamp,
        updatedAt: stamp,
        navigation: {
          pages: ["home", "catalog", "sources", "automations", "events", "settings"],
          views: ["task.list", "requirement.list", "adr.list", "diagram.list", "component.list", "service.list"].map(
            (operation) => ({ operation, view: "default" }),
          ),
        },
      }),
    );
    assert.equal(created.outcome, "committed");
  });

  const server = await startBrowserServer(PG_URL);
  const page = await launchCdpPage();
  try {
    await server.invoke("workspace.open", { workspaceId: id });
    const { navigation } = await browserWorkspaceCalls(server)(ops.navigation, {});
    assert.deepEqual(
      navigation.views.map(({ operation }) => operation),
      ["task.list", "defect.list", "milestone.list", "product.list", "person.list"],
    );
    const graph = graphOperationsClient({
      invoke: (name, input) => server.invoke(name, graphRow.parse(input)),
    });
    for (const type of ["task", "defect", "milestone", "product", "person", "glossary-term"]) {
      const detail = await graph.types({ type });
      assert.ok("type" in detail, `${type} is unavailable`);
    }
    const { plugins } = await server.invoke("workspace.plugins", {});
    assert.ok(Array.isArray(plugins));
    const worktree = plugins.map((plugin) => graphRow.parse(plugin)).find(({ id }) => id === "source.worktree");
    assert.equal(worktree?.["enabled"], false);
    await createTrackerDefect(server, "migrated-tracker-defect", "Дефект в перенесённом пространстве");
    await openTracker(page, server.url);
    await checkTrackerHome(page, "Дефект в перенесённом пространстве");
  } finally {
    await page.close();
    await server.stop();
  }
});
