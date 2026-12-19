import { test } from "node:test";
import assert from "node:assert/strict";
import {
  graph,
  type Graph,
  type Justification,
  type GraphStorage,
  type Scope,
} from "../packages/contracts/graph/src/index.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import type { PluginContext } from "../packages/plugin-api/src/index.ts";

const scope: Scope = { graphId: "g", subject: "s", revision: "1" };
const signal = new AbortController().signal;

function createQueue() {
  const queues = new Map<string, Promise<void>>();
  return async (id: string): Promise<() => void> => {
    const previous = queues.get(id) ?? Promise.resolve();
    let release = () => {};
    queues.set(
      id,
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    await previous;
    return release;
  };
}

function createStorage(): GraphStorage {
  const lock = createQueue();
  const rows = new Map<string, readonly Justification[]>();
  const receipts = new Map<string, Map<string, string>>();
  return {
    async transaction(s, abort, work) {
      const release = await lock(s.graphId);
      try {
        let next = rows.get(s.graphId) ?? [];
        const saved = new Map(receipts.get(s.graphId));
        await work({
          load: () => Promise.resolve(next),
          save: (items) => {
            next = items;
            return Promise.resolve();
          },
          receipt: (id) => Promise.resolve(saved.get(id)),
          record: (id, payload) => {
            saved.set(id, payload);
            return Promise.resolve();
          },
        });
        if (abort.aborted) return { outcome: "rolled_back" };
        rows.set(s.graphId, next);
        receipts.set(s.graphId, saved);
        return { outcome: "committed" };
      } finally {
        release();
      }
    },
    read(s) {
      return Promise.resolve(rows.get(s.graphId) ?? []);
    },
  };
}

async function setup(storage: GraphStorage): Promise<Graph> {
  let service: Graph | undefined;
  const context = {
    provide(token, value) {
      if (token.name === graph.name) service = value as Graph;
      return () => {};
    },
  } as PluginContext;
  await createGraph(storage).setup(context);
  assert.ok(service);
  return service;
}

void test("history, targeted retraction and retry use the storage contract", async () => {
  const service = await setup(createStorage());
  const changes = ["a", "b"].map((id) => ({
    kind: "support",
    value: { id, fact: id, validFrom: "2026-01-01T00:00:00Z" },
  }));
  assert.deepEqual(await service.apply(scope, "first", changes, signal), { outcome: "committed" });
  assert.deepEqual(await service.apply(scope, "first", changes, signal), { outcome: "committed" });
  await assert.rejects(service.apply(scope, "first", changes.slice(0, 1), signal), /request conflict/);
  await service.apply(
    scope,
    "revoke",
    [{ kind: "revoke", value: { id: "a", validFrom: "2026-02-01T00:00:00Z" } }],
    signal,
  );
  assert.equal((await service.read(scope, { asOf: "2026-01-15T00:00:00Z" }, signal)).items.length, 2);
  assert.equal((await service.read(scope, { asOf: "2026-02-15T00:00:00Z" }, signal)).items.length, 1);
});

void test("concurrent identical requests serialize without duplicate supports", async () => {
  const service = await setup(createStorage());
  const changes = [{ kind: "support", value: { id: "a", fact: "x", validFrom: "2026-01-01T00:00:00Z" } }];
  const outcomes = await Promise.all([
    service.apply(scope, "same", changes, signal),
    service.apply(scope, "same", changes, signal),
  ]);
  assert.deepEqual(outcomes, [{ outcome: "committed" }, { outcome: "committed" }]);
  assert.equal((await service.read(scope, { asOf: "2026-02-01T00:00:00Z" }, signal)).items.length, 1);
});

void test("storage outcomes and cancellation propagate through graph", async () => {
  for (const outcome of ["rolled_back", "committed", "unknown"] as const) {
    const storage: GraphStorage = { transaction: () => Promise.resolve({ outcome }), read: () => Promise.resolve([]) };
    const service = await setup(storage);
    assert.deepEqual(await service.apply(scope, "id", [], signal), { outcome });
    const aborted = AbortSignal.abort();
    assert.deepEqual(await service.apply(scope, "id", [], aborted), { outcome: "rolled_back" });
    await assert.rejects(service.read(scope, {}, aborted));
  }
});
