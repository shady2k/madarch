import "./dom.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { UiComponentContext } from "../packages/contracts/ui/src/index.ts";
import { readSidebarConfig } from "../plugins/nav/sidebar/src/areas.ts";
import { useSectionCounts, type SpaceGroup } from "../plugins/nav/sidebar/src/spaces.ts";
import { useCatalogData } from "../plugins/page/catalog/src/state.ts";
import { loadCatalogEntries } from "../plugins/page/catalog/src/model.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function createEventHub() {
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  const subscribeEvent: NonNullable<UiComponentContext["subscribeEvent"]> = (topic, _version, handler) => {
    const set = listeners.get(topic) ?? new Set();
    set.add(handler);
    listeners.set(topic, set);
    return () => {
      set.delete(handler);
    };
  };
  const emit = (topic: string, payload: unknown) => {
    for (const fn of listeners.get(topic) ?? []) fn(payload);
  };
  return { subscribeEvent, emit };
}

void test("sidebar refetches on incomplete graph.counts.live and skips refetch on complete snapshot", async () => {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const hub = createEventHub();
  let countCalls = 0;
  let taskCount = 1;
  const ctx: UiComponentContext = {
    instanceId: "sidebar-live-test",
    componentId: "nav.sidebar",
    operations: [
      { name: "graph.counts", owner: "graph", description: "Counts" },
      { name: "task.list", owner: "task", entityType: "task", description: "Tasks" },
      { name: "requirement.list", owner: "requirement", entityType: "requirement", description: "Requirements" },
    ],
    pages: [],
    route: [],
    signal: new AbortController().signal,
    component: () => () => null,
    renderComponent: () => Promise.resolve(document.createElement("div")),
    renderBlock: () => document.createElement("div"),
    subscribeEvent: hub.subscribeEvent,
    invoke: (name) => {
      assert.equal(name, "graph.counts");
      countCalls++;
      return Promise.resolve({ "task.list": taskCount, "requirement.list": 2 });
    },
  };
  const groups: readonly SpaceGroup[] = [
    {
      key: "area:work",
      kind: "area",
      id: "work",
      label: "Work",
      items: [
        { name: "task.list", label: "Tasks", space: "Work" },
        { name: "requirement.list", label: "Requirements", space: "Work" },
      ],
    },
  ];
  const config = readSidebarConfig([]);
  let latest: ReadonlyMap<string, number> = new Map();
  function Probe() {
    latest = useSectionCounts(ctx, groups, config);
    return null;
  }
  try {
    await act(async () => {
      root.render(<Probe />);
      await Promise.resolve();
      await Promise.resolve();
    });
    assert.equal(countCalls, 1);
    assert.equal(latest.get("task.list"), 1);

    // Complete live snapshot updates counts without triggering an extra graph.counts call.
    await act(async () => {
      hub.emit("graph.counts.live", { revision: "2", counts: { "task.list": 5, "requirement.list": 2 } });
      await new Promise((r) => setTimeout(r, 260));
    });
    assert.equal(countCalls, 1);
    assert.equal(latest.get("task.list"), 5);

    // Incomplete live snapshot (missing task.list) must schedule a fallback graph.counts fetch.
    taskCount = 9;
    await act(async () => {
      hub.emit("graph.counts.live", { revision: "3", counts: { "requirement.list": 2 } });
      await new Promise((r) => setTimeout(r, 260));
    });
    assert.equal(countCalls, 2);
    assert.equal(latest.get("task.list"), 9);
  } finally {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  }
});

void test("catalog reuses complete graph.counts.live snapshot without extra graph.counts call", async () => {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const hub = createEventHub();
  let countCalls = 0;
  const ctx: UiComponentContext = {
    instanceId: "catalog-live-test",
    componentId: "page.catalog",
    operations: [
      { name: "graph.counts", owner: "graph", description: "Counts" },
      { name: "graph.types", owner: "graph", description: "Types" },
      {
        name: "task.list",
        owner: "task",
        entityType: "task",
        description: "Tasks",
        collection: { label: "Tasks", space: "Work", columns: ["title"] },
      },
      {
        name: "requirement.list",
        owner: "requirement",
        entityType: "requirement",
        description: "Requirements",
        collection: { label: "Requirements", space: "Spec", columns: ["statement"] },
      },
    ],
    pages: [],
    route: [],
    signal: new AbortController().signal,
    component: () => () => null,
    renderComponent: () => Promise.resolve(document.createElement("div")),
    renderBlock: () => document.createElement("div"),
    subscribeEvent: hub.subscribeEvent,
    invoke: (name) => {
      if (name === "graph.counts") {
        countCalls++;
        return Promise.resolve({ "task.list": 1, "requirement.list": 2 });
      }
      if (name === "graph.types") {
        return Promise.resolve({
          types: [
            {
              type: "task",
              entityKind: "work.task",
              collection: { label: "Tasks", space: "Work", columns: ["title"] },
            },
            {
              type: "requirement",
              entityKind: "requirement",
              collection: { label: "Requirements", space: "Spec", columns: ["statement"] },
            },
          ],
        });
      }
      return Promise.resolve({});
    },
  };
  let observedCounts: Record<string, number | undefined> = {};
  function Probe() {
    const data = useCatalogData(ctx);
    observedCounts = Object.fromEntries((data?.entries ?? []).map((entry) => [entry.listOp, entry.count]));
    return null;
  }
  try {
    await act(async () => {
      root.render(<Probe />);
      await new Promise((r) => setTimeout(r, 30));
    });
    assert.equal(countCalls, 1);
    assert.equal(observedCounts["task.list"], 1);
    assert.equal(observedCounts["requirement.list"], 2);

    // Complete live snapshot updates catalog counts in place with zero extra graph.counts calls.
    await act(async () => {
      hub.emit("graph.counts.live", { revision: "10", counts: { "task.list": 7, "requirement.list": 4 } });
      await new Promise((r) => setTimeout(r, 260));
    });
    assert.equal(countCalls, 1);
    assert.equal(observedCounts["task.list"], 7);
    assert.equal(observedCounts["requirement.list"], 4);

    // loadCatalogEntries only queries collections missing from liveCounts.
    const requestedBatches: string[][] = [];
    const partialEntries = await loadCatalogEntries(
      {
        ...ctx,
        invoke: (name, input) => {
          if (name === "graph.counts") {
            requestedBatches.push((input as { collections: string[] }).collections);
            return Promise.resolve({ "requirement.list": 11 });
          }
          return ctx.invoke(name, input, ctx.signal);
        },
      },
      {},
      undefined,
      new Map([["task.list", 7]]),
    );
    assert.deepEqual(requestedBatches, [["requirement.list"]]);
    assert.equal(partialEntries.find((e) => e.listOp === "task.list")?.count, 7);
    assert.equal(partialEntries.find((e) => e.listOp === "requirement.list")?.count, 11);
  } finally {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  }
});

void test("delayed catalog load (6) does not overwrite a newer live snapshot (7)", async () => {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const hub = createEventHub();
  let resolveStaleCounts: ((value: unknown) => void) | undefined;
  const ctx: UiComponentContext = {
    instanceId: "catalog-stale-load-test",
    componentId: "page.catalog",
    operations: [
      { name: "graph.counts", owner: "graph", description: "Counts" },
      { name: "graph.types", owner: "graph", description: "Types" },
      {
        name: "task.list",
        owner: "task",
        entityType: "task",
        description: "Tasks",
        collection: { label: "Tasks", space: "Work", columns: ["title"] },
      },
    ],
    pages: [],
    route: [],
    signal: new AbortController().signal,
    component: () => () => null,
    renderComponent: () => Promise.resolve(document.createElement("div")),
    renderBlock: () => document.createElement("div"),
    subscribeEvent: hub.subscribeEvent,
    invoke: (name) => {
      if (name === "graph.counts") {
        return new Promise((resolve) => {
          resolveStaleCounts = resolve;
        });
      }
      if (name === "graph.types") {
        return Promise.resolve({
          types: [
            {
              type: "task",
              entityKind: "work.task",
              collection: { label: "Tasks", space: "Work", columns: ["title"] },
            },
          ],
        });
      }
      return Promise.resolve({});
    },
  };
  let observedTaskCount: number | undefined;
  function Probe() {
    const data = useCatalogData(ctx);
    observedTaskCount = data?.entries?.find((entry) => entry.listOp === "task.list")?.count;
    return null;
  }
  try {
    await act(async () => {
      root.render(<Probe />);
      await Promise.resolve();
      await Promise.resolve();
    });
    assert.ok(resolveStaleCounts);

    // Newer live snapshot arrives while the initial catalog fetch is still in flight.
    await act(async () => {
      hub.emit("graph.counts.live", { revision: "7", counts: { "task.list": 7 } });
      await Promise.resolve();
    });

    // Stale initial fetch resolves later with count 6; it must NOT overwrite 7.
    await act(async () => {
      resolveStaleCounts?.({ "task.list": 6 });
      await new Promise((r) => setTimeout(r, 30));
    });
    assert.equal(observedTaskCount, 7);

    // An older revision (6) arriving later must also be ignored.
    await act(async () => {
      hub.emit("graph.counts.live", { revision: "6", counts: { "task.list": 6 } });
      await Promise.resolve();
    });
    assert.equal(observedTaskCount, 7);
  } finally {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  }
});
