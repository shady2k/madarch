import "./dom.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { UiComponentContext } from "../packages/contracts/ui/src/index.ts";
import { createSidebar } from "../plugins/nav/sidebar/src/index.ts";
import { useSectionCounts, type SpaceGroup } from "../plugins/nav/sidebar/src/spaces.ts";
import { readSidebarConfig } from "../plugins/nav/sidebar/src/areas.ts";
import { createCatalog } from "../plugins/page/catalog/src/index.ts";
import { createPageObject } from "../plugins/page/object/src/index.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function hasLiveSubscriptions(plugin: { manifest: { optional?: readonly unknown[] } }): boolean {
  const opt = plugin.manifest.optional ?? [];
  const events = opt.find(
    (item): item is { name?: string; extensions?: readonly Record<string, unknown>[] } =>
      typeof item === "object" && item !== null && (item as { name?: string }).name === "events",
  );
  if (!events?.extensions) return false;
  const hasFill = events.extensions.some(
    (ext) => ext.slot === "event.subscription" && ext.id === "fill.changed" && ext.eventVersion === "1.0.0",
  );
  const hasCounts = events.extensions.some(
    (ext) =>
      ext.slot === "event.subscription" &&
      ext.id === "graph.committed" &&
      ext.eventVersion === "1.0.0" &&
      ext.countProjection === "graph.counts.live",
  );
  return hasFill && hasCounts;
}

function createSidebarTestFixture() {
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  const ac = new AbortController();
  let currentCount = 1;
  let invokeCount = 0;
  const subscribeEvent: UiComponentContext["subscribeEvent"] = (topic, _version, cb) => {
    const set = listeners.get(topic) ?? new Set();
    set.add(cb);
    listeners.set(topic, set);
    return () => set.delete(cb);
  };
  const context: UiComponentContext = {
    instanceId: "sidebar-sse-test",
    componentId: "nav.sidebar",
    operations: [
      { name: "graph.counts", owner: "graph", description: "Counts" },
      { name: "item.list", owner: "items", description: "Items" },
    ],
    pages: [],
    route: [],
    signal: ac.signal,
    component: () => () => null,
    renderComponent: () => null,
    renderBlock: () => null,
    invoke: (name) => (assert.equal(name, "graph.counts"), invokeCount++, Promise.resolve({ "item.list": currentCount })),
    subscribeEvent,
  };
  return { context, listeners, ac, setCount: (n: number) => (currentCount = n), invokes: () => invokeCount };
}

void test("sidebar, catalog, and object declare optional live SSE event subscriptions", () => {
  assert.equal(hasLiveSubscriptions(createSidebar()), true);
  assert.equal(hasLiveSubscriptions(createCatalog()), true);
  assert.equal(hasLiveSubscriptions(createPageObject()), true);
});

const SAMPLE_GROUPS: readonly SpaceGroup[] = [
  {
    key: "area:main",
    kind: "area",
    id: "main",
    label: "Main",
    items: [{ name: "item.list", label: "Items", space: "main" }],
  },
];

void test("sidebar section counts refresh with debounce on fill.changed and graph.counts.live", async () => {
  const fx = createSidebarTestFixture();
  const config = readSidebarConfig([]);
  let observed: number | undefined;
  function Probe() {
    observed = useSectionCounts(fx.context, SAMPLE_GROUPS, config).get("item.list");
    return null;
  }
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  try {
    await act(async () => {
      root.render(<Probe />);
      await Promise.resolve();
    });
    assert.equal(fx.invokes(), 1);
    assert.equal(observed, 1);
    fx.setCount(7);
    await act(async () => {
      for (const fn of fx.listeners.get("fill.changed") ?? []) fn({});
      for (const fn of fx.listeners.get("fill.changed") ?? []) fn({});
      for (const fn of fx.listeners.get("graph.counts.live") ?? []) fn({ revision: "2", counts: { "item.list": 7 } });
      await new Promise((r) => setTimeout(r, 280));
    });
    assert.equal(fx.invokes(), 2);
    assert.equal(observed, 7);
  } finally {
    act(() => {
      root.unmount();
    });
    container.remove();
    fx.ac.abort();
  }
});
