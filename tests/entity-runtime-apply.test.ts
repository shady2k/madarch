import assert from "node:assert/strict";
import { it } from "node:test";
import type { ApplyOutcome, Graph } from "../packages/contracts/graph/src/index.ts";
import { safeApply } from "../packages/entity-runtime/src/index.ts";

const scope = { graphId: "graph", subject: "writer", revision: "1" };
const signal = new AbortController().signal;
const backend = (apply: Graph["apply"]): Graph => ({
  apply,
  read: () => Promise.resolve({ items: [] }),
});

for (const outcome of ["committed", "rolled_back", "unknown"] as const) {
  void it(`preserves a graph outcome of ${outcome}`, async () => {
    const changes = Object.freeze([]);
    let forwarded: Parameters<Graph["apply"]> | undefined;
    const graph = backend((...args) => {
      forwarded = args;
      return Promise.resolve({ outcome, extra: true });
    });
    const result = await safeApply(graph, scope, "request", changes, signal);
    assert.deepEqual(forwarded, [scope, "request", changes, signal]);
    assert.deepEqual(result, { outcome });
    assert.ok(Object.isFrozen(result));
  });
}

void it("reports unknown when the graph write rejects", async () => {
  const graph = backend(() => Promise.reject(new Error("connection lost")));
  assert.deepEqual(await safeApply(graph, scope, "request", [], signal), { outcome: "unknown" });
});

void it("reports unknown when the graph returns an invalid outcome", async () => {
  const invalid = { outcome: "unexpected" } as unknown as ApplyOutcome;
  const graph = backend(() => Promise.resolve(invalid));
  assert.deepEqual(await safeApply(graph, scope, "request", [], signal), { outcome: "unknown" });
});
