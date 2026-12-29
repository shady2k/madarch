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

void it("copies and freezes only the conditional receipt fields", async () => {
  const entity = { id: "node", version: 1 };
  const value = { entity, unchanged: true as const, extra: true };
  const receipt = { outcome: "committed" as const, value, extra: true };
  const condition = { id: entity.id, expectedVersion: 1, observedVersion: 1, patch: {} };
  const result = await safeApply(
    backend(() => Promise.resolve(receipt)),
    scope,
    "request",
    [],
    signal,
    condition,
  );
  assert.deepEqual(result, { outcome: "committed", value: { entity, unchanged: true } });
  assert.ok(Object.isFrozen(result) && Object.isFrozen(result.value));
  assert.ok(!Object.isFrozen(receipt) && !Object.isFrozen(value));
});

void it("retains the version conflict without exposing other rollback fields", async () => {
  const value = { entity: { id: "node" } };
  const receipt = { outcome: "rolled_back" as const, conflict: "version" as const, value };
  const result = await safeApply(
    backend(() => Promise.resolve(receipt)),
    scope,
    "request",
    [],
    signal,
  );
  assert.deepEqual(result, { outcome: "rolled_back", conflict: "version" });
  assert.ok(Object.isFrozen(result) && !Object.isFrozen(receipt));
});

void it("retains reason and gaps on rollback without exposing extra fields", async () => {
  const gaps = [{ code: "revoked_node" as const, entityId: "node:UC-001", fix: "Use a new ID." }];
  const receipt = { outcome: "rolled_back" as const, reason: "revoked_node" as const, gaps, value: { entity: {} } };
  const result = await safeApply(
    backend(() => Promise.resolve(receipt)),
    scope,
    "request",
    [],
    signal,
  );
  assert.deepEqual(result, { outcome: "rolled_back", reason: "revoked_node", gaps });
  assert.ok(Object.isFrozen(result));
});
