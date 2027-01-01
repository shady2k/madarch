import { graphRow } from "../packages/contracts/graph/src/index.ts";
import { defineEntityTestOperation } from "../test-support/entity-test-operations.ts";
import assert from "node:assert/strict";
import { afterEach, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  graphCountTopic,
  graphCountVersion,
  type RowsResult,
  type UiComponentContext,
} from "../packages/contracts/ui/src/index.ts";
import { useEmbedData } from "../plugins/page/object/src/embed-view-data.ts";

if (typeof document === "undefined") GlobalRegistrator.register();
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
const roots: Root[] = [];

afterEach(() => {
  for (const r of roots.splice(0)) {
    act(() => {
      r.unmount();
    });
  }
  document.body.innerHTML = "";
});

function rowsResult(titles: readonly string[]): RowsResult {
  return {
    format: "row-set",
    version: "1.0.0",
    source: { entityKind: "view.query", id: "q-1" },
    entityKind: "use-case",
    idField: "id",
    titleField: "title",
    rows: titles.map((title, index) => ({
      id: `uc-${String(index + 1)}`,
      title,
    })),
    total: titles.length,
    offset: 0,
    limit: 25,
    view: { display: "table", density: "normal", columns: ["title"] },
  };
}

function Harness({ context }: { context: UiComponentContext }) {
  const state = useEmbedData({
    context,
    list: true,
    source: { entityKind: "view.query", id: "q-1" },
    rowsOpName: "data-query.rows",
  });
  const names = state.data
    ? state.data.rows.map((r) => (typeof r.title === "string" ? r.title : "")).join(",")
    : "loading";
  return <div>{names}</div>;
}

const flush = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10));
  });

function baseContext(
  signal: AbortSignal,
  invoke: UiComponentContext["invoke"],
  subscribeEvent: NonNullable<UiComponentContext["subscribeEvent"]>,
  setTabState: NonNullable<UiComponentContext["setTabState"]>,
): UiComponentContext {
  return {
    instanceId: "embed-test",
    componentId: "page.object.embed",
    operations: [],
    invoke,
    signal,
    subscribeEvent,
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
    component: () => () => null,
    activeTarget: { kind: "object", ref: { entityKind: "view.query", id: "q-1" }, view: "view-1" },
    setTabState,
  };
}

const queryRows = defineEntityTestOperation("data-query.rows", graphRow);
type CountSnapshot = { revision: string; counts: Record<string, number> };

function createHarness() {
  const listeners = new Set<(payload: CountSnapshot) => void>();
  let snapshot: CountSnapshot | undefined;
  let serverRows: string[] = [];
  let rowCalls = 0;
  let tabStateCalls = 0;
  const ctrl = new AbortController();
  const makeSubscribe = (): NonNullable<UiComponentContext["subscribeEvent"]> => (topic, version, listener) => {
    if (topic !== graphCountTopic || version !== graphCountVersion) return () => {};
    listeners.add(listener);
    if (snapshot)
      queueMicrotask(() => {
        if (listeners.has(listener)) listener(snapshot);
      });
    return () => listeners.delete(listener);
  };
  const invoke: UiComponentContext["invoke"] = (name) => {
    if (name !== queryRows.name) return Promise.resolve(null);
    rowCalls += 1;
    return Promise.resolve(rowsResult(serverRows));
  };
  const setTabState = () => {
    tabStateCalls += 1;
  };
  return {
    makeContext: () => baseContext(ctrl.signal, invoke, makeSubscribe(), setTabState),
    emit: (revision: string, count: number) => {
      const next = { revision, counts: { "use-case.list": count } };
      snapshot = next;
      act(() => {
        for (const listener of [...listeners]) listener(next);
      });
    },
    setRows: (rows: string[]) => {
      serverRows = rows;
    },
    counts: () => ({ rowCalls, tabStateCalls }),
  };
}

test("reconciles rows on the first graph.counts.live snapshot after SSE reconnect and avoids reload loops", async () => {
  const harness = createHarness();
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);

  act(() => {
    root.render(<Harness context={harness.makeContext()} />);
  });
  await flush();
  assert.deepEqual(harness.counts(), { rowCalls: 1, tabStateCalls: 0 });
  assert.equal(container.textContent, "");

  harness.setRows(["Acceptance Flight"]);
  harness.emit("101", 1);
  await flush();
  assert.deepEqual(harness.counts(), { rowCalls: 2, tabStateCalls: 0 });
  assert.equal(container.textContent, "Acceptance Flight");

  act(() => {
    root.render(<Harness context={harness.makeContext()} />);
  });
  harness.emit("101", 1);
  await flush();
  assert.deepEqual(harness.counts(), { rowCalls: 2, tabStateCalls: 0 });

  harness.setRows(["Acceptance Flight", "Second Case"]);
  harness.emit("102", 2);
  await flush();
  assert.deepEqual(harness.counts(), { rowCalls: 3, tabStateCalls: 0 });
  assert.equal(container.textContent, "Acceptance Flight,Second Case");
});
