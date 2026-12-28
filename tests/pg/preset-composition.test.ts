import assert from "node:assert/strict";
import { test } from "node:test";
import { launchCdpPage, startBrowserServer } from "../ui-browser-cdp.test.ts";
import { PG_URL } from "./pg-helpers.ts";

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
    await server.invoke("workspace.create", { name: "Tracker catalog", plugins: ["milestone", "task"] });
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
