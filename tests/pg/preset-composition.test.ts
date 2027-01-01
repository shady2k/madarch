import { startOperations } from "../../test-support/start-flow-operations.ts";
import { defineEntityTestOperation } from "../../test-support/entity-test-operations.ts";
import { z } from "zod";
import {
  checkTrackerHome,
  checkTrackerOnboarding,
  checkTrackerPages,
  createTrackerDefect,
  openTracker,
  trackerScreenshot,
  trackerViewports,
} from "./tracker-browser.ts";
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

const workspacePlugins = defineEntityTestOperation(
  "workspace.plugins",
  z.object({ plugins: z.array(z.object({ id: z.string(), enabled: z.boolean() })) }),
);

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
    for (const [width, height] of trackerViewports) {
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

async function seedLegacyTracker(id: string, stamp: string) {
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
}

void test("versioned developer workspace opens Tracker views after migration", { timeout: 40_000 }, async () => {
  const id = `legacy-tracker-${crypto.randomUUID()}`;
  const stamp = new Date().toISOString();
  await seedLegacyTracker(id, stamp);

  const server = await startBrowserServer(PG_URL);
  const page = await launchCdpPage();
  try {
    const call = browserWorkspaceCalls(server);
    await call(startOperations.open, { workspaceId: id });
    const { navigation } = await call(ops.navigation, {});
    assert.deepEqual(
      navigation.views.map(({ operation }) => operation),
      ["task.list", "defect.list", "milestone.list", "product.list", "person.list"],
    );
    const graph = graphOperationsClient({
      invoke: (name, input) => server.invoke(name, graphRow.parse(input)),
    });
    const types = [
      "task",
      "defect",
      "milestone",
      "product",
      "person",
      "glossary-term",
      "requirement",
      "feature",
      "goal",
    ];
    for (const type of types) {
      const detail = await graph.types({ type });
      assert.ok("type" in detail, `${type} is unavailable`);
    }
    const { plugins } = await call(workspacePlugins, {});
    const worktree = plugins.find((plugin) => plugin.id === "source.worktree");
    assert.equal(worktree?.enabled, false);
    await createTrackerDefect(server, "migrated-tracker-defect", "Дефект в перенесённом пространстве");
    await openTracker(page, server.url);
    await checkTrackerHome(page, "Дефект в перенесённом пространстве");
  } finally {
    await page.close();
    await server.stop();
  }
});
