import assert from "node:assert/strict";
import { afterEach, test } from "bun:test";
import "./dom.ts";
import { act, createElement, useMemo } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { UiComponentContext } from "../packages/contracts/ui/src/index.ts";
import { useEventFeed } from "../plugins/page/logs/src/feed-data.ts";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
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
type Entry = { readonly row: Row; readonly commit: number };
type Input = { limit?: number; cursor?: string; afterSnapshot?: string };
type Hook = ReturnType<typeof useEventFeed>;
type Hooks = {
  listener: ((payload: unknown) => void) | undefined;
  ready: ((source: "snapshot" | "stream") => void) | undefined;
};
function pageOf(entries: readonly Entry[], input: Input, snapshot: string) {
  const sorted = [...entries].sort((a, b) => (BigInt(b.row.seq) > BigInt(a.row.seq) ? 1 : -1)).map((e) => e.row);
  const limit = input.limit ?? 2;
  const start =
    input.cursor === undefined ? 0 : sorted.findIndex((item) => BigInt(item.seq) < BigInt(input.cursor ?? "0"));
  const slice = sorted.slice(start < 0 ? sorted.length : start, (start < 0 ? sorted.length : start) + limit + 1);
  const items = slice.slice(0, limit);
  const last = items.at(-1);
  return { items, snapshot, ...(slice.length > limit && last ? { cursor: last.seq } : {}) };
}
function makeCtx(entries: Entry[], calls: Input[], hooks: Hooks, clock: { epoch: number }): UiComponentContext {
  return {
    signal: new AbortController().signal,
    operations: [],
    subscribeEvent: (
      _topic: string,
      _version: string,
      onEvent: (payload: unknown) => void,
      onReady?: (source: "snapshot" | "stream") => void,
    ) => {
      hooks.listener = onEvent;
      hooks.ready = onReady;
      return () => undefined;
    },
    invoke: (_op: string, input: unknown) => {
      const parsed = input as Input;
      calls.push(parsed);
      const snapshot = `${String(clock.epoch)}:${String(clock.epoch + 1)}:`;
      const visible = entries.filter((entry) => entry.commit > 0 && entry.commit <= clock.epoch);
      const after = parsed.afterSnapshot === undefined ? undefined : Number(parsed.afterSnapshot.split(":")[0]);
      const fresh = after === undefined ? visible : visible.filter((entry) => entry.commit > after);
      return Promise.resolve(pageOf(fresh, parsed, snapshot));
    },
  } as unknown as UiComponentContext;
}
function Probe({ ctx, latest }: { ctx: UiComponentContext; latest: { current?: Hook } }) {
  const names = useMemo(() => ({ current: new Map<string, string>() }), []);
  latest.current = useEventFeed(ctx, { enabled: true, op: "events.list", limit: 2 }, names);
  return null;
}
function seqs(items: readonly { seq: string | number }[]): Array<string | number> {
  return items.map((item) => item.seq);
}
async function mountSnapshots(initial: readonly Entry[]) {
  const entries = [...initial];
  const calls: Input[] = [];
  const hooks: Hooks = { listener: undefined, ready: undefined };
  const clock = { epoch: 1 };
  const latest: { current?: Hook } = {};
  const ctx = makeCtx(entries, calls, hooks, clock);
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
  const commit = (rows: readonly Row[], epoch: number) => {
    entries.push(...rows.map((item) => ({ row: item, commit: epoch })));
    clock.epoch = epoch;
  };
  const emit = async () => {
    await act(async () => {
      hooks.listener?.({});
      await tick();
    });
  };
  return { calls, feed, commit, emit };
}

test("snapshot boundary returns a late commit below newer pages while paused", async () => {
  const h = await mountSnapshots([
    { row: row(10), commit: 1 },
    { row: row(9), commit: 1 },
    { row: row(8), commit: 1 },
  ]);
  assert.deepEqual(seqs(h.feed().state.items), ["10", "9"]);
  act(() => {
    h.feed().live.setMode("paused");
  });
  h.commit([row(13), row(12), row(11)], 2);
  await h.emit();
  assert.equal(h.feed().live.pending, 3);
  assert.deepEqual(seqs(h.feed().state.items), ["10", "9"]);
  const refreshCalls = h.calls.slice(1);
  assert.ok(refreshCalls.every((call) => call.afterSnapshot === "1:2:"));
  assert.deepEqual(
    refreshCalls.map(({ cursor }) => cursor),
    [undefined, "12"],
  );
  h.commit([row(3)], 3);
  await h.emit();
  assert.equal(h.feed().live.pending, 4);
  assert.ok(h.calls.at(-1)?.afterSnapshot === "2:3:");
  assert.equal(h.calls.at(-1)?.cursor, undefined);
  await act(async () => {
    await h.feed().live.flush();
  });
  assert.deepEqual(seqs(h.feed().state.items), ["13", "12", "11", "10", "9", "3"]);
  const before = h.calls.length;
  h.commit([row(14)], 4);
  await h.emit();
  assert.equal(h.calls.length, before + 1);
  assert.equal(h.calls.at(-1)?.afterSnapshot, "3:4:");
});

type SearchInput = Input & { search?: string };
function makeSearchCtx(calls: Input[], hooks: Hooks, state: { committed: boolean }): UiComponentContext {
  return {
    signal: new AbortController().signal,
    operations: [{ name: "graph.search" }],
    subscribeEvent: (
      _topic: string,
      _version: string,
      onEvent: (payload: unknown) => void,
      onReady?: (source: "snapshot" | "stream") => void,
    ) => {
      hooks.listener = onEvent;
      hooks.ready = onReady;
      return () => undefined;
    },
    invoke: (op: string, input: unknown) => {
      if (op === "graph.search") return Promise.resolve({ items: [{ id: "alias-y" }] });
      const parsed = input as SearchInput;
      calls.push(parsed);
      const alias = parsed.search === "alias-y";
      const snapshot = alias ? "5:9:5,6" : "5:9:5";
      const visible = Boolean(state.committed && alias && parsed.afterSnapshot?.includes(",6"));
      return Promise.resolve({ items: visible ? [row(2)] : [], snapshot });
    },
  } as unknown as UiComponentContext;
}
async function mountSearch() {
  const calls: Input[] = [];
  const hooks: Hooks = { listener: undefined, ready: undefined };
  const state = { committed: false };
  const latest: { current?: Hook } = {};
  const ctx = makeSearchCtx(calls, hooks, state);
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
  const emit = async () => {
    await act(async () => {
      hooks.listener?.({});
      await tick();
    });
  };
  return { calls, state, feed, emit };
}
test("search aliases keep a boundary safe across snapshots with different active xids", async () => {
  const h = await mountSearch();
  await act(async () => {
    h.feed().setQuery("foo");
    await tick();
  });
  h.calls.splice(0);
  act(() => {
    h.feed().live.setMode("paused");
  });
  h.state.committed = true;
  await h.emit();
  assert.ok(h.calls.length > 0);
  assert.ok(h.calls.every((call) => call.afterSnapshot === "5:9:5,6"));
  assert.equal(h.feed().live.pending, 1);
  await act(async () => {
    await h.feed().live.flush();
  });
  assert.deepEqual(seqs(h.feed().state.items), ["2"]);
});
