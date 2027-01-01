import assert from "node:assert/strict";
import { afterEach, test } from "bun:test";
import "./dom.ts";
import { act, createElement, useMemo } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { UiComponentContext } from "../packages/contracts/ui/src/index.ts";
import { eventsListInput } from "../packages/contracts/graph/src/operations.ts";
import { eventFeedContext } from "../test-support/event-feed-context.ts";
import { useEventFeed } from "../plugins/page/logs/src/feed-data.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const roots: Root[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    act(() => {
      root.unmount();
    });
  document.body.innerHTML = "";
});
const tick = () =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, 10);
  });
const row = (seq: number) => ({
  seq: String(seq),
  id: `e-${String(seq)}`,
  topic: "entity.updated",
  occurredAt: "2026-12-21T10:00:00Z",
  summary: `Row ${String(seq)}`,
});
type Row = ReturnType<typeof row>;
type Input = Pick<ReturnType<typeof eventsListInput.parse>, "limit" | "cursor">;
type Hook = ReturnType<typeof useEventFeed>;
type Hooks = {
  listener: (() => void) | undefined;
  ready: ((source: "snapshot" | "stream") => void) | undefined;
};
function startIndex(rows: readonly Row[], cursor: string | undefined): number {
  if (cursor === undefined) return 0;
  const index = rows.findIndex((item) => BigInt(item.seq) < BigInt(cursor));
  return index < 0 ? rows.length : index;
}
function pageOf(rows: readonly Row[], input: Input) {
  const limit = input.limit ?? 50;
  const start = startIndex(rows, input.cursor);
  const slice = rows.slice(start, start + limit + 1);
  const items = slice.slice(0, limit);
  const last = items.at(-1);
  return { items, ...(slice.length > limit && last ? { cursor: last.seq } : {}) };
}
function makeCtx(rows: Row[], calls: Input[], hooks: Hooks): UiComponentContext {
  return eventFeedContext({
    operations: [],
    subscribeEvent: (_topic, _version, onEvent, onReady) => {
      hooks.listener = () => {
        onEvent({});
      };
      hooks.ready = onReady;
      return () => undefined;
    },
    invoke: (_op, input) => {
      const parsed = eventsListInput.parse(input);
      calls.push(parsed);
      return Promise.resolve(pageOf(rows, parsed));
    },
  });
}
function Probe({ ctx, latest }: { ctx: UiComponentContext; latest: { current?: Hook } }) {
  const names = useMemo(() => ({ current: new Map<string, string>() }), []);
  latest.current = useEventFeed(ctx, { enabled: true, op: "events.list", limit: 2 }, names);
  return null;
}
function seqs(items: readonly { seq: string | number }[]): Array<string | number> {
  return items.map((item) => item.seq);
}
async function mountFeed(initial: readonly Row[]) {
  const rows = [...initial];
  const calls: Input[] = [];
  const hooks: Hooks = { listener: undefined, ready: undefined };
  const latest: { current?: Hook } = {};
  const ctx = makeCtx(rows, calls, hooks);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => {
    root.render(createElement(Probe, { ctx, latest }));
    await tick();
  });
  const feed = () => {
    assert.ok(latest.current);
    return latest.current;
  };
  const emit = async (source?: "stream") => {
    await act(async () => {
      if (source) hooks.ready?.(source);
      else hooks.listener?.();
      await tick();
    });
  };
  return { rows, calls, feed, emit };
}

test("reconnect buffers more than one page down to the known boundary", async () => {
  const h = await mountFeed([10, 9, 8, 7, 6, 5, 4, 3, 2, 1].map(row));
  assert.deepEqual(seqs(h.feed().state.items), ["10", "9"]);
  assert.equal(h.feed().state.cursor, "9");
  act(() => {
    h.feed().live.setMode("paused");
  });
  h.rows.unshift(...[15, 14, 13, 12, 11].map(row));
  await h.emit("stream");
  assert.equal(h.feed().live.pending, 5);
  assert.deepEqual(
    h.calls.map(({ cursor }) => cursor),
    [undefined, undefined, "14", "12"],
  );
  assert.deepEqual(seqs(h.feed().state.items), ["10", "9"]);
  await act(async () => {
    await h.feed().live.flush();
  });
  assert.deepEqual(seqs(h.feed().state.items), ["15", "14", "13", "12", "11", "10", "9"]);
  assert.equal(h.feed().state.cursor, "9");
  assert.equal(h.feed().live.mode, "live");
});

test("load more and live refresh keep loaded pages and cursor", async () => {
  const h = await mountFeed([10, 9, 8, 7, 6, 5].map(row));
  assert.deepEqual(seqs(h.feed().state.items), ["10", "9"]);
  await act(async () => {
    await h.feed().live.load(h.feed().state.cursor);
  });
  assert.deepEqual(seqs(h.feed().state.items), ["10", "9", "8", "7"]);
  assert.equal(h.feed().state.cursor, "7");
  h.rows.unshift(row(11));
  await h.emit();
  assert.equal(h.feed().live.pending, 1);
  await act(async () => {
    await h.feed().live.flush();
  });
  assert.deepEqual(seqs(h.feed().state.items), ["11", "10", "9", "8", "7"]);
  assert.equal(h.feed().state.cursor, "7");
  h.rows.unshift(row(12));
  await h.emit();
  assert.deepEqual(seqs(h.feed().state.items), ["12", "11", "10", "9", "8", "7"]);
  assert.equal(h.feed().state.cursor, "7");
  await act(async () => {
    await h.feed().live.load(h.feed().state.cursor);
  });
  assert.deepEqual(seqs(h.feed().state.items), ["12", "11", "10", "9", "8", "7", "6", "5"]);
});

test("paused single events advance the reconciled boundary past buffered pages", async () => {
  const h = await mountFeed([10, 9, 8, 7, 6, 5].map(row));
  act(() => {
    h.feed().live.setMode("paused");
  });
  h.rows.unshift(...[15, 14, 13, 12, 11].map(row));
  await h.emit();
  assert.equal(h.feed().live.pending, 5);
  assert.equal(h.calls.length, 4);
  h.rows.unshift(row(16));
  await h.emit();
  assert.equal(h.feed().live.pending, 6);
  assert.equal(h.calls.length, 5);
  assert.equal(h.calls.at(-1)?.cursor, undefined);
  h.rows.unshift(row(17));
  await h.emit();
  assert.equal(h.feed().live.pending, 7);
  assert.equal(h.calls.length, 6);
  assert.equal(h.calls.at(-1)?.cursor, undefined);
  assert.deepEqual(seqs(h.feed().state.items), ["10", "9"]);
});

test("filter change resets the reconciled boundary", async () => {
  const h = await mountFeed([10, 9, 8, 7, 6, 5].map(row));
  act(() => {
    h.feed().live.setMode("paused");
  });
  h.rows.unshift(row(20));
  await act(async () => {
    h.feed().setFilters({ category: "changes", entityType: "task" });
    await tick();
  });
  assert.deepEqual(seqs(h.feed().state.items), ["20", "10"]);
  assert.equal(h.feed().live.pending, 0);
  const before = h.calls.length;
  h.rows.unshift(row(21));
  await h.emit();
  assert.equal(h.calls.length, before + 1);
  assert.equal(h.calls.at(-1)?.cursor, undefined);
  assert.equal(h.feed().live.pending, 1);
});
