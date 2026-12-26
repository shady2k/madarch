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
type FeedState = ReturnType<typeof useEventFeed>["state"];
function makeCtx(
  initial: Promise<unknown>,
  calls: unknown[],
  subscribe: (listener: (payload: unknown) => void) => void,
): UiComponentContext {
  return {
    signal: new AbortController().signal,
    operations: [],
    subscribeEvent: (_topic: string, _version: string, onEvent: (payload: unknown) => void) => {
      subscribe(onEvent);
      return () => undefined;
    },
    invoke: (op: string, input: unknown) => {
      calls.push({ op, input });
      return calls.length === 1 ? initial : Promise.resolve({ items: [row(2), row(1)] });
    },
  } as unknown as UiComponentContext;
}
function Probe({ ctx, stateRef }: { ctx: UiComponentContext; stateRef: { current: FeedState } }) {
  const names = useMemo(() => ({ current: new Map<string, string>() }), []);
  stateRef.current = useEventFeed(ctx, { enabled: true, op: "events.list", limit: 2 }, names).state;
  return null;
}
const callCount = (calls: readonly unknown[]) => calls.length;

test("reconcile waits for an initial load and fetches rows that arrived during it", async () => {
  let resolveInitial: (raw: unknown) => void = () => undefined;
  const initial = new Promise((resolve) => {
    resolveInitial = resolve;
  });
  let emit: ((payload: unknown) => void) | undefined;
  const calls: unknown[] = [];
  const ctx = makeCtx(initial, calls, (listener) => {
    emit = listener;
  });
  const stateRef: { current: FeedState } = { current: { items: [], status: "loading" } };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => {
    root.render(createElement(Probe, { ctx, stateRef }));
    await Promise.resolve();
  });
  assert.equal(calls.length, 1);
  await act(async () => {
    emit?.({});
    await tick();
  });
  assert.equal(calls.length, 1);
  await act(async () => {
    resolveInitial({ items: [row(1)] });
    await tick();
    await tick();
  });
  assert.equal(callCount(calls), 2);
  assert.deepEqual(
    stateRef.current.items.map(({ seq }) => seq),
    ["2", "1"],
  );
});
