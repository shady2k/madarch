import "./dom.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { graphOperation } from "../packages/contracts/graph/src/operations.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { UiComponentContext } from "../packages/contracts/ui/src/index.ts";
import { createSidebar } from "../plugins/nav/sidebar/src/index.ts";
import { useSectionCounts, type SpaceGroup } from "../plugins/nav/sidebar/src/spaces.ts";
import { readSidebarConfig } from "../plugins/nav/sidebar/src/areas.ts";
import { createCatalog } from "../plugins/page/catalog/src/index.ts";
import { createPageObject } from "../plugins/page/object/src/index.ts";
import { useEmbedData } from "../plugins/page/object/src/embed-view-data.ts";
import { subscribeDomain } from "../plugins/interface/web/src/domain-events.ts";
import { createSseResponse } from "../plugins/interface/web/src/ui-sse.ts";
import type { Operations } from "../packages/contracts/operations/src/index.ts";
import { platformEvents, type PlatformEvents, type Subscription } from "../packages/contracts/queue/src/index.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type SsePayload = z.infer<ReturnType<typeof z.json>> | undefined;
type SseListeners = Map<string, Set<(payload: SsePayload) => void>>;
const fillStatus = { name: "fill.status", owner: "test", description: "Fill status" };
const counts = { name: graphOperation.counts.name, owner: "test", description: "Counts" };

function hasLiveSubscriptions(plugin: Plugin): boolean {
  const events = plugin.manifest.optional?.find((item) => item.name === platformEvents.name);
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
  const listeners = new Map<string, Set<(payload: SsePayload) => void>>();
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
    renderComponent: () => Promise.resolve(document.createElement("div")),
    renderBlock: () => document.createElement("div"),
    invoke: (name) => (
      assert.equal(name, "graph.counts"),
      invokeCount++,
      Promise.resolve({ "item.list": currentCount })
    ),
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

function createE2eBus() {
  const busListeners = new Map<string, Set<Parameters<PlatformEvents["subscribe"]>[1]>>();
  const bus: PlatformEvents = {
    listEvents: () => [
      {
        topic: "fill.changed",
        eventVersion: "1.0.0",
        owner: "fill",
        triggerable: false,
        locales: { en: { title: "Fill changed" }, ru: { title: "Заполнение обновлено" } },
      },
      {
        topic: "graph.committed",
        eventVersion: "1.0.0",
        owner: "graph",
        triggerable: false,
        locales: { en: { title: "Graph committed" }, ru: { title: "Граф сохранён" } },
      },
    ],
    emit: async (event) => {
      for (const fn of busListeners.get(event.topic) ?? []) await fn(event, new AbortController().signal);
    },
    stage: () => Promise.resolve(),
    subscribe: (sub: Subscription, handler) => {
      assert.equal(sub.ephemeral, true);
      const group = busListeners.get(sub.topic) ?? new Set();
      group.add(handler);
      busListeners.set(sub.topic, group);
      return () => group.delete(handler);
    },
  };
  return bus;
}

const E2E_SUBSCRIPTIONS = [
  {
    owner: "ui.sidebar",
    extension: {
      slot: "event.subscription",
      id: "fill.changed",
      eventVersion: "1.0.0",
      accessOperation: "fill.status",
    },
  },
  {
    owner: "ui.sidebar",
    extension: {
      slot: "event.subscription",
      id: "graph.committed",
      eventVersion: "1.0.0",
      accessOperation: "graph.counts",
      countProjection: "graph.counts.live",
    },
  },
] as const;

function createE2eDomainHandle(bus: PlatformEvents, getState: () => { rev: string; count: number }) {
  const ops: Operations = {
    list: () => ["fill.status", "graph.counts"],
    describe: (name) => (name === fillStatus.name ? fillStatus : name === counts.name ? counts : undefined),
    describeAll: () => [
      {
        name: "item.list",
        owner: "items",
        description: "Items",
        collection: { label: "Items", space: "main", columns: [] },
      },
    ],
    invoke: (name) => {
      const { rev, count } = getState();
      return name === counts.name
        ? Promise.resolve({ revision: rev, counts: { "item.list": count } })
        : Promise.resolve({});
    },
  };
  const domain = subscribeDomain(
    {
      eventWorkspace: () => "ws-1",
      eventSource: () => bus,
      eventSubscriptions: E2E_SUBSCRIPTIONS,
      compileEventPayload: () => () => {},
    },
    ops,
  );
  assert.ok(domain);
  return domain;
}

function createE2eUiContext(
  sseListeners: SseListeners,
  signal: AbortSignal,
  getCount: () => number,
  onRows: () => void,
): UiComponentContext {
  return {
    instanceId: "e2e-sse",
    componentId: "nav.sidebar",
    operations: [
      { name: "graph.counts", owner: "graph", description: "Counts" },
      { name: "item.list", owner: "items", description: "Items" },
    ],
    pages: [],
    route: [],
    signal,
    component: () => () => null,
    renderComponent: () => Promise.resolve(document.createElement("div")),
    renderBlock: () => document.createElement("div"),
    invoke: (name) => {
      const count = getCount();
      if (name === counts.name) return Promise.resolve({ "item.list": count });
      onRows();
      return Promise.resolve({
        format: "row-set",
        version: "1.0.0",
        columns: [],
        rows: [{ id: `row-${String(count)}` }],
        total: count,
      });
    },
    subscribeEvent: (topic, _version, cb) => {
      const set = sseListeners.get(topic) ?? new Set();
      set.add(cb);
      sseListeners.set(topic, set);
      return () => set.delete(cb);
    },
  };
}

function parseSseFrames(chunk: string): Array<{ event: string; data: SsePayload }> {
  const frames: Array<{ event: string; data: SsePayload }> = [];
  for (const block of chunk.split("\n\n")) {
    let event = "message";
    let data = "";
    for (const line of block.split("\n")) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) data += line.slice(5).trim();
    }
    if (data) frames.push({ event, data: z.json().parse(JSON.parse(data)) });
  }
  return frames;
}

const domainFrame = z.object({ topic: z.string(), payload: z.json().optional() });

function dispatchSseBlock(block: string, sseListeners: SseListeners): void {
  for (const frame of parseSseFrames(block)) {
    if (frame.event !== "domain-event" || !frame.data || typeof frame.data !== "object") continue;
    const parsed = domainFrame.safeParse(frame.data);
    if (!parsed.success) continue;
    for (const fn of sseListeners.get(parsed.data.topic) ?? []) fn(parsed.data.payload);
  }
}

async function startSsePump(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  sseListeners: SseListeners,
): Promise<void> {
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    buffer += decoder.decode(value, { stream: true });
    const idx = buffer.lastIndexOf("\n\n");
    if (idx === -1) continue;
    dispatchSseBlock(buffer.slice(0, idx + 2), sseListeners);
    buffer = buffer.slice(idx + 2);
  }
}

function createE2eDomainFixture() {
  const bus = createE2eBus();
  const state = { rev: "1", count: 2, rowsCalls: 0 };
  const domain = createE2eDomainHandle(bus, () => state);
  const sseListeners = new Map<string, Set<(payload: SsePayload) => void>>();
  const reqController = new AbortController();
  const response = createSseResponse(
    new Request("http://localhost/api/ui/events", { signal: reqController.signal }),
    { subscribe: () => () => {}, readyEvent: () => ({ changed: [], removed: [], revision: 0 }) },
    {},
    false,
    domain,
  );
  const reader = response.body?.getReader();
  assert.ok(reader, "expected SSE response body stream");
  const pump = startSsePump(reader, sseListeners);
  const ac = new AbortController();
  const context = createE2eUiContext(
    sseListeners,
    ac.signal,
    () => state.count,
    () => {
      state.rowsCalls++;
    },
  );
  return {
    bus,
    context,
    rowsCalls: () => state.rowsCalls,
    bump: (nextRev: string, nextCount: number) => {
      state.rev = nextRev;
      state.count = nextCount;
    },
    stop: async () => {
      reqController.abort();
      ac.abort();
      await pump.catch(() => {});
    },
  };
}

void test("sidebar counts and object list refresh end-to-end through /api/ui/events SSE on fill.changed", async () => {
  const fx = createE2eDomainFixture();
  const config = readSidebarConfig([]);
  const observed: { count: number | undefined; total: number | undefined } = {
    count: undefined,
    total: undefined,
  };
  function Probe() {
    observed.count = useSectionCounts(fx.context, SAMPLE_GROUPS, config).get("item.list");
    observed.total = useEmbedData({
      context: fx.context,
      list: true,
      source: { entityKind: "type", id: "t1" },
      rowsOpName: "item.rows",
    }).data?.total;
    return null;
  }
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  try {
    await act(async () => {
      root.render(<Probe />);
      await new Promise((r) => setTimeout(r, 40));
    });
    assert.deepEqual([observed.count, observed.total, fx.rowsCalls()], [2, 2, 1]);
    fx.bump("2", 9);
    await act(async () => {
      await fx.bus.emit({ id: "fc-1", topic: "fill.changed", version: "1.0.0", workspaceId: "ws-1", payload: {} });
      await new Promise((r) => setTimeout(r, 320));
    });
    assert.deepEqual([observed.count, observed.total, fx.rowsCalls()], [9, 9, 2]);
  } finally {
    act(() => {
      root.unmount();
    });
    container.remove();
    await fx.stop();
  }
});
