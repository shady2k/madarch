import { expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { operations, type Operations } from "../packages/contracts/operations/src/index.ts";
import { hashHref, record } from "../packages/contracts/ui/src/index.ts";
import { buildRuntimeWiring } from "../apps/madarch/src/graph-wiring.ts";
import { readHost } from "../apps/madarch/src/host.ts";
import { OPTIONAL_UI_SLOTS } from "../apps/madarch/src/web-plugins.ts";
import type { UiUpdateEvent } from "../plugins/interface/web/src/build-prebuilt.ts";
import { contributionKey } from "../plugins/interface/web/src/prebuilt-assets.ts";
import { uiAssets } from "../plugins/interface/web/src/ui-assets.ts";
import { createUiEventsResponse } from "../plugins/interface/web/src/workspace-loader.ts";
import { trackerUi } from "../plugins/view/tracker/src/index.ts";
import { SharedReact } from "./ui-platform-widgets.ts";
import {
  createTrackerHarness,
  flush,
  trackerContributions,
  trackerModules,
} from "../test-support/ui-tracker-fixture.ts";
import { makeSseReader } from "../test-support/ui-tracker-registry.ts";
const TRACKER_KEYS = [
  "page:tracker",
  "object-extension:view.tracker:milestone-work",
  "object-extension:view.tracker:task-move-stage",
  "object-extension:view.tracker:person-tasks",
] as const;
const hasBtn = (el: ParentNode, label: string) =>
  [...el.querySelectorAll("button")].some((b) => b.textContent === label);
const clickBtn = (el: ParentNode, label: string) =>
  SharedReact.act(() => {
    [...el.querySelectorAll("button")].find((b) => b.textContent === label)?.click();
  });
const extsOf = (h: ReturnType<typeof createTrackerHarness>) =>
  h.slots.envFor([], () => Promise.resolve(null), new AbortController().signal).objectExtensions ?? [];
function startSseServer(dir: string) {
  const access = JSON.stringify({
    principal: { id: "local" },
    revision: "1",
    permissions: ["workspace.read", "workspace.write", "marketplace.read"],
  });
  const host = readHost({ MADARCH_HOME: dir, MADARCH_HOST_ACCESS: access }, true);
  const { g, start, ops, opProvides } = buildRuntimeWiring(host, "memory", true);
  let opsSvc: Operations | undefined;
  const cap = {
    manifest: { id: "test-ops", requires: [operations.name], provides: [] },
    setup: (c: { get: (t: typeof operations) => Operations | undefined }) => void (opsSvc = c.get(operations)),
  };
  const grants = {
    ...g.grants,
    ...start.grants,
    operations: { read: [...g.opReads, ...start.opReads], provide: opProvides },
    "test-ops": { read: [operations.name], provide: [] },
  };
  const kernel = createKernel({ plugins: [...g.plugins, ...start.plugins, ops, cap], grants });
  const modules = trackerModules();
  const on = () =>
    !OPTIONAL_UI_SLOTS.has(trackerUi.name) ||
    (start.workspace.enabledPlugins(host.current().workspaceId)?.has(trackerUi.name) ?? false);
  const ui = uiAssets(
    () => (on() ? [{ owner: trackerUi.name, value: modules }] : []),
    [],
    undefined,
    0,
    undefined,
    (fn) => host.subscribe(fn),
  );
  return { kernel, ui, getOps: () => opsSvc };
}
async function verifyLiveDeltaCycle(removed: UiUpdateEvent["removed"]) {
  const live = createTrackerHarness();
  await live.mount(hashHref("tracker"), async (el) => {
    expect(el.textContent).toContain("Ship tracker");
    await SharedReact.act(() => {
      live.slots.update({ changed: [], removed });
    });
    await flush();
    expect(el.textContent).toContain("Page unavailable");
    expect(live.slots.navPages.some((p) => p.pageId === "tracker")).toBe(false);
    expect(extsOf(live).some((e) => e.extensionId.startsWith("view.tracker:"))).toBe(false);
    await SharedReact.act(() => {
      live.slots.update(trackerContributions());
    });
    await flush();
    expect(el.textContent).toContain("Ship tracker");
    expect(live.slots.navPages.filter((p) => p.pageId === "tracker")).toHaveLength(1);
    expect(extsOf(live).filter((e) => e.extensionId.startsWith("view.tracker:"))).toHaveLength(3);
  });
}

async function runSseCycle(opsSvc: Operations, readEvent: ReturnType<typeof makeSseReader<UiUpdateEvent>>) {
  const readyKeys = new Set((await readEvent("ready")).changed.map(contributionKey));
  expect(TRACKER_KEYS.every((k) => readyKeys.has(k))).toBe(true);
  await opsSvc.invoke("workspace.update-plugins", { disable: [trackerUi.name] });
  const removedEv = await readEvent("ui-update", (e) => e.removed.length > 0);
  const removedKeys = new Set(removedEv.removed.map((r) => `${r.slot}:${r.id}`));
  expect(TRACKER_KEYS.every((k) => removedKeys.has(k))).toBe(true);
  const cold = createTrackerHarness({ trackerEnabled: false });
  await cold.mount(hashHref("tracker"), (el) => {
    expect(el.textContent).toContain("Page unavailable");
    expect(cold.slots.navPages.some((p) => p.pageId === "tracker")).toBe(false);
  });
  await opsSvc.invoke("workspace.update-plugins", { enable: [trackerUi.name] });
  const addedKeys = (await readEvent("ui-update", (e) => e.changed.length > 0)).changed.map(contributionKey);
  expect(TRACKER_KEYS.every((k) => addedKeys.filter((x) => x === k).length === 1)).toBe(true);
  await verifyLiveDeltaCycle(removedEv.removed);
}
test("workspace.update-plugins drives real SSE 1->0->1 cycle for all 4 contributions with watchMs=0 and cold disabled deep link", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-tracker-sse-"));
  const prevHome = process.env.MADARCH_HOME;
  process.env.MADARCH_HOME = dir;
  const { kernel, ui, getOps } = startSseServer(dir);
  const sseAbort = new AbortController();
  try {
    await kernel.start();
    const opsSvc = getOps();
    if (!opsSvc) throw new Error("Missing operations service");
    await opsSvc.invoke("workspace.create", { name: "Tracker SSE", template: "product-management" });
    const sseRes = createUiEventsResponse(
      new Request("http://127.0.0.1/api/ui/events", { signal: sseAbort.signal }),
      ui,
      {},
    );
    if (!sseRes.body) throw new Error("Missing SSE body");
    await runSseCycle(opsSvc, makeSseReader<UiUpdateEvent>(sseRes.body.getReader()));
  } finally {
    sseAbort.abort();
    ui.close();
    await kernel.stop();
    if (prevHome === undefined) delete process.env.MADARCH_HOME;
    else process.env.MADARCH_HOME = prevHome;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("milestone tab isolates faults, removes live without reload, re-enables cleanly, and honors access revocation", async () => {
  const h = createTrackerHarness();
  await h.mount(hashHref("collection", "milestone.list", "ms-1"), async (host) => {
    expect(host.textContent).toContain("1 of 4 tasks done");
    expect(host.textContent).toContain("Completion criteria · 1");
    const bad = {
      slot: "component" as const,
      version: "1.0.1",
      url: "/broken.js",
      componentId: "view.tracker.milestone-work",
      framework: "react" as const,
      render: () => {
        throw new Error("tracker boom");
      },
    };
    await SharedReact.act(() => {
      h.slots.update([bad]);
    });
    expect(host.textContent).toContain("Stage 2");
    expect(host.textContent).not.toContain("tracker boom");
    const tabs = () => [...host.querySelectorAll('[role="tab"]')].filter((n) => n.textContent === "Work progress");
    await SharedReact.act(h.disableTracker);
    await flush();
    expect(tabs()).toHaveLength(0);
    await SharedReact.act(h.enableTracker);
    await flush();
    expect(tabs()).toHaveLength(1);
    h.revokeTasks();
    await SharedReact.act(h.access.bump);
    await flush();
    expect(tabs()).toHaveLength(0);
  });
});

async function assertMoveOrder(taskId: string, expectedVersion: number) {
  const h = createTrackerHarness();
  await h.mount(hashHref("collection", "task.list", taskId), async (host) => {
    expect(hasBtn(host, "Move to another stage")).toBe(true);
    expect(h.log.stageQueries.length).toBeGreaterThan(0);
    expect(h.log.stageQueries.every((q) => q.partOf === "ms-1")).toBe(true);
    await clickBtn(host, "Move to another stage");
    await flush();
    await clickBtn(document.body, "Delivery");
    await flush();
    expect(h.log.moved).toHaveLength(1);
    const p = record(h.log.moved[0]);
    expect([p?.taskId, p?.toStageId, p?.expectedVersion]).toEqual([taskId, "stg-2", expectedVersion]);
    expect(typeof p?.requestId === "string" && p.requestId.trim().length > 0).toBe(true);
  });
}

test("task move-stage resolves milestone in both edge orders, hides when ambiguous or missing either op, and handles write failure without retry", async () => {
  await assertMoveOrder("tsk-1", 3);
  await assertMoveOrder("tsk-2", 2);
  const noMove = (el: HTMLElement) => {
    expect(hasBtn(el, "Move to another stage")).toBe(false);
  };
  const amb = createTrackerHarness();
  for (const id of ["tsk-ambiguous", "tsk-no-ms"]) await amb.mount(hashHref("collection", "task.list", id), noMove);
  await createTrackerHarness({ withStageList: true, withMoveStage: false }).mount(
    hashHref("collection", "task.list", "tsk-1"),
    noMove,
  );
  await createTrackerHarness({ withStageList: false, withMoveStage: true }).mount(
    hashHref("collection", "task.list", "tsk-1"),
    noMove,
  );
  const failing = createTrackerHarness();
  failing.log.failMove = true;
  await failing.mount(hashHref("collection", "task.list", "tsk-1"), async (host) => {
    await clickBtn(host, "Move to another stage");
    await flush();
    const [opsBefore, getsBefore] = [failing.log.opsFetches, failing.log.taskGets];
    await clickBtn(document.body, "Delivery");
    await flush();
    expect(failing.log.moved).toHaveLength(1);
    const reqId = record(failing.log.moved[0])?.requestId;
    expect(typeof reqId === "string" && reqId.trim().length > 0).toBe(true);
    expect(failing.log.opsFetches).toBeGreaterThan(opsBefore);
    expect(failing.log.taskGets).toBeGreaterThan(getsBefore);
  });
});

test("person block ignores arbitrary person.identity without provider key, queries only confirmed key, and distinguishes zero tasks", async () => {
  const h = createTrackerHarness();
  await h.mount(hashHref("collection", "person.list", "per-arbitrary"), (el) => {
    expect(el.textContent).toContain("Assignee is not linked to this record.");
    expect(el.textContent).not.toContain("Ship tracker");
    expect(h.log.taskListQueries).toHaveLength(0);
  });
  await h.mount(hashHref("collection", "person.list", "per-alice"), (el) => {
    expect(el.textContent).toContain("Ship tracker");
    expect(el.textContent).not.toContain("Wire stages");
    expect(h.log.taskListQueries.some((q) => q.assignee === "user-alice")).toBe(true);
  });
  await h.mount(hashHref("collection", "person.list", "per-empty"), (el) => {
    expect(el.textContent).toContain("No tasks assigned.");
    expect(el.textContent).not.toContain("Assignee is not linked");
    expect(h.log.taskListQueries.some((q) => q.assignee === "user-zero")).toBe(true);
  });
});
