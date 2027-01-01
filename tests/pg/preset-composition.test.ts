import { browserAutomationOps } from "../../test-support/browser-workspace-operations.ts";
import { browserWorkspaceCalls, browserWorkspaceOps as ops } from "../../test-support/browser-workspace-operations.ts";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

async function checkDeveloperPages(page: Awaited<ReturnType<typeof launchCdpPage>>, url: string) {
  await page.navigate(`${url}/#automations`);
  await page.waitFor(`location.origin === ${JSON.stringify(url)}`);
  assert.equal(
    await page.evalJs(
      `fetch("/api/auth/local", {method: "POST", headers: {"content-type": "application/json"}, body: "{}"}).then(r => r.status)`,
    ),
    204,
  );
  await page.evalJs(`localStorage.setItem("madarch.language", "ru"); location.reload()`);
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ] as const) {
    await page.setViewport(width, height);
    if (width === 1440) {
      await page.waitFor(
        `Array.from(document.querySelectorAll("aside#app-nav .nav-scroll-groups a")).some(a => a.textContent.includes("Дефекты"))`,
      );
      assert.equal(
        await page.evalJs(
          `Array.from(document.querySelectorAll("aside#app-nav .nav-scroll-groups a")).some(a => a.textContent.includes("Требования"))`,
        ),
        false,
      );
    }
    await page.waitFor(`Boolean(document.querySelector('header a[href$="/fill-from-sources/run"]'))`);
    await page.waitFor(
      `document.body.innerText.includes("Fill from sources") || document.body.innerText.includes("Заполнение из источников")`,
    );
    if (process.env.MADARCH_TEST_SCREENSHOTS)
      await page.screenshot(join(process.env.MADARCH_TEST_SCREENSHOTS, `automations-${String(width)}.png`));
    await page.evalJs(`location.hash = "#catalog"`);
    await page.waitFor(`Boolean(document.querySelector("[data-testid=catalog-row-task]"))`);
    if (process.env.MADARCH_TEST_SCREENSHOTS)
      await page.screenshot(join(process.env.MADARCH_TEST_SCREENSHOTS, `catalog-${String(width)}.png`));
    await page.evalJs(`location.hash = "#automations"`);
  }
}

async function checkDeveloperOnboarding(page: Awaited<ReturnType<typeof launchCdpPage>>, source: string) {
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

void test("tracker workspace exposes its navigation and Fill workflow", { timeout: 40_000 }, async () => {
  const source = mkdtempSync(join(tmpdir(), "tracker-source-"));
  const server = await startBrowserServer(PG_URL, { MADARCH_SOURCE_LOCAL_ROOTS: source });
  const page = await launchCdpPage();
  try {
    await browserWorkspaceCalls(server)(ops.create, { name: "Tracker", template: "tracker" });
    const { navigation } = await browserWorkspaceCalls(server)(ops.nullableNavigation, {});
    assert.match(JSON.stringify(navigation), /task\.list/);
    const rules = await browserWorkspaceCalls(server)(browserAutomationOps.rules, {});
    assert.match(JSON.stringify(rules.items), /fill-from-sources/);
    const queries = await browserWorkspaceCalls(server)(ops.dataQuery.list, {});
    assert.match(JSON.stringify(queries.items), /defect\.list/);
    const defect = await browserWorkspaceCalls(server)(ops.defect.create, {
      requestId: "tracker-sidebar-defect",
      identifier: "DEF-TRACKER-SIDEBAR",
      name: "Tracker navigation fixture",
    });
    assert.equal(defect.outcome, "committed");
    await checkDeveloperPages(page, server.url);
    await checkDeveloperOnboarding(page, source);
  } finally {
    await page.close();
    await server.stop();
    rmSync(source, { recursive: true, force: true });
  }
});
