import assert from "node:assert/strict";
import { afterEach, test } from "bun:test";
import "./dom.ts";
import { act, createElement, useMemo } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { UiComponentContext } from "../packages/contracts/ui/src/index.ts";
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
type FeedState = ReturnType<typeof useEventFeed>["state"];
type FeedPage = { items: ReturnType<typeof row>[] };

function makeCtx(
  initial: Promise<FeedPage>,
  calls: string[],
  subscribe: (listener: () => void) => void,
): UiComponentContext {
  return eventFeedContext({
    operations: [],
    subscribeEvent: (_topic: string, _version: string, onEvent) => {
      subscribe(() => {
        onEvent({});
      });
      return () => undefined;
    },
    invoke: (op) => {
      calls.push(op);
      return calls.length === 1 ? initial : Promise.resolve({ items: [row(2), row(1)] });
    },
  });
}
function Probe({ ctx, stateRef }: { ctx: UiComponentContext; stateRef: { current: FeedState } }) {
  const names = useMemo(() => ({ current: new Map<string, string>() }), []);
  stateRef.current = useEventFeed(ctx, { enabled: true, op: "events.list", limit: 2 }, names).state;
  return null;
}
const callCount = (calls: readonly string[]) => calls.length;

test("reconcile waits for an initial load and fetches rows that arrived during it", async () => {
  let resolveInitial: (raw: FeedPage) => void = () => undefined;
  const initial = new Promise<FeedPage>((resolve) => {
    resolveInitial = resolve;
  });
  let emit: (() => void) | undefined;
  const calls: string[] = [];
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
    emit?.();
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
