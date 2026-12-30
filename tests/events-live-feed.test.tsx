import assert from "node:assert/strict";
import { afterEach, test } from "bun:test";
import "./dom.ts";
import { act } from "react";
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { UiComponentContext } from "../packages/contracts/ui/src/index.ts";
import { asRows, type FeedRequest, type FeedState } from "../plugins/page/logs/src/feed-types.ts";
import { liveCollectionProps, useLiveFeed, type LiveState } from "../plugins/page/logs/src/live-feed.ts";
import type { EventItem } from "../plugins/page/logs/src/event-row.tsx";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
const roots: Root[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) {
    act(() => {
      root.unmount();
    });
  }
  document.body.innerHTML = "";
});
const tick = () => new Promise((resolve) => setTimeout(resolve, 10));
const item = (seq: number, summary: string): EventItem => ({
  seq,
  id: `e-${String(seq)}`,
  topic: "entity.updated",
  occurredAt: "2026-12-21T10:00:00Z",
  summary,
});

type HarnessState = {
  listener?: ((payload: unknown) => void) | undefined;
  ready?: ((source: "snapshot" | "stream") => void) | undefined;
  scrollTop: number;
  scrollTos: number[];
  subscriptions: Array<[string, string]>;
  current: { items: EventItem[] };
  server: EventItem[];
  loads: Array<string | undefined>;
  requestCalls: number;
  pageLimit?: number;
};

function makeState(): HarnessState {
  return {
    scrollTop: 0,
    scrollTos: [],
    subscriptions: [],
    current: { items: [] },
    server: [item(2, "Old")],
    loads: [],
    requestCalls: 0,
  };
}

function makeRequest(state: HarnessState): FeedRequest {
  return {
    get state(): FeedState {
      return { items: state.current.items, status: "ready" };
    },
    load: (cursor) => {
      state.loads.push(cursor);
      return Promise.resolve();
    },
    refresh: () => {
      state.requestCalls += 1;
      const items = state.pageLimit ? state.server.slice(-state.pageLimit) : state.server;
      return Promise.resolve({ items: [...items] });
    },
    apply: (raw) => {
      state.current.items = asRows(raw);
    },
    prepend: (items) => {
      const bySeq = new Map(state.current.items.map((item) => [BigInt(item.seq), item]));
      for (const item of items) bySeq.set(BigInt(item.seq), item);
      state.current.items = [...bySeq.values()].sort((a, b) => (BigInt(a.seq) > BigInt(b.seq) ? -1 : 1));
    },
  };
}

function makeContext(state: HarnessState): UiComponentContext {
  const ctx = {
    subscribeEvent: (
      topic: string,
      version: string,
      onEvent: (payload: unknown) => void,
      onReady?: typeof state.ready,
    ) => {
      state.subscriptions.push([topic, version]);
      state.listener = onEvent;
      state.ready = onReady;
      return () => undefined;
    },
    scroll: {
      top: () => state.scrollTop,
      to: (top: number) => {
        state.scrollTos.push(top);
      },
    },
  };
  return ctx as unknown as UiComponentContext;
}

function mountProbe(ctx: UiComponentContext, request: FeedRequest) {
  const filters = {};
  let latest: LiveState | undefined;
  function Probe() {
    latest = useLiveFeed(ctx, true, request, "", filters);
    return createElement("div", null, `${latest.mode}:${String(latest.pending)}`);
  }
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  act(() => {
    root.render(createElement(Probe));
  });
  const get = () => {
    assert.ok(latest);
    return latest;
  };
  return { host, get };
}

function harness() {
  const state = makeState();
  const request = makeRequest(state);
  const ctx = makeContext(state);
  const probe = mountProbe(ctx, request);
  const emit = async () => {
    await act(async () => {
      state.listener?.({});
      await tick();
    });
  };
  return {
    ...probe,
    emit,
    server: state.server,
    loads: state.loads,
    scrollTos: state.scrollTos,
    subscriptions: state.subscriptions,
    requestCalls: () => state.requestCalls,
    setScrollTop: (value: number) => {
      state.scrollTop = value;
    },
    setPageLimit: (limit: number) => {
      state.pageLimit = limit;
    },
    items: () => state.current.items,
    ready: () => state.ready,
  };
}

test("live feed buffers new events while paused and flushes back to live", async () => {
  const h = harness();
  assert.deepEqual(h.subscriptions, [["event.log.appended", "1.0.0"]]);
  assert.equal(h.get().mode, "live");
  await h.emit();
  assert.equal(h.get().pending, 0);
  assert.equal(h.host.textContent, "live:0");
  h.server.push(item(3, "Fresh one"));
  await h.emit();
  assert.equal(h.get().mode, "live");
  assert.equal(h.get().pending, 0);
  assert.equal(h.host.textContent, "live:0");
  act(() => {
    h.get().setMode("paused");
  });
  assert.equal(h.get().mode, "paused");
  h.server.push(item(4, "Fresh two"));
  await h.emit();
  assert.equal(h.get().pending, 1);
  assert.equal(liveCollectionProps(h.get()).liveStream, "paused");
  assert.equal(liveCollectionProps(h.get()).liveBuffer, "paused");
  assert.equal(liveCollectionProps(h.get()).liveBufferCount, 1);
  await act(async () => {
    await h.get().flush();
  });
  assert.equal(h.get().mode, "live");
  assert.equal(h.get().pending, 0);
  assert.deepEqual(h.scrollTos, [0]);
  assert.equal(h.get().scrolled, false);
  await act(async () => {
    await h.get().load("7");
  });
  assert.deepEqual(h.loads, ["7"]);
  assert.equal(h.get().mode, "paused");
});

test("scrolling down auto-pauses and marks the buffer as scroll", async () => {
  const h = harness();
  await h.emit();
  h.setScrollTop(120);
  await act(async () => {
    window.dispatchEvent(new Event("scroll"));
    await tick();
  });
  assert.equal(h.get().mode, "paused");
  assert.equal(h.get().scrolled, true);
  h.server.push(item(5, "Fresh after scroll"));
  await h.emit();
  assert.equal(h.get().pending, 1);
  const props = liveCollectionProps(h.get());
  assert.equal(props.liveStream, "paused");
  assert.equal(props.liveBuffer, "scroll");
  // A reconnect notification refreshes immediately without losing the buffered count.
  assert.ok(h.ready());
  h.server.push(item(6, "Fresh on reconnect"));
  await act(async () => {
    h.ready()?.("stream");
    await tick();
  });
  assert.equal(h.get().pending, 2);
  assert.ok(h.requestCalls() >= 3);
});

test("paused buffer keeps rows across pages and prepends all of them on flush", async () => {
  const h = harness();
  h.setPageLimit(1);
  await h.emit();
  act(() => {
    h.get().setMode("paused");
  });
  h.server.push(item(3, "Fresh three"));
  await h.emit();
  assert.equal(h.get().pending, 1);
  h.server.push(item(4, "Fresh four"));
  await h.emit();
  assert.equal(h.get().pending, 2);
  await act(async () => {
    await h.get().flush();
  });
  assert.equal(h.get().mode, "live");
  assert.equal(h.get().pending, 0);
  assert.deepEqual(
    h.items().map(({ seq }) => seq),
    [4, 3, 2],
  );
});
