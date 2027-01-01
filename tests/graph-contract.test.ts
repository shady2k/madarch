import { test } from "node:test";
import assert from "node:assert/strict";
import {
  graph,
  graphStorage,
  type ApplyOutcome,
  type Graph,
  type GraphStorage,
  type GraphTransaction,
  type Justification,
  type Scope,
  GRAPH_EVENTS,
} from "../packages/contracts/graph/src/index.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";

const scope: Scope = { graphId: "g", subject: "s", revision: "1" };
const signal = new AbortController().signal;

interface StorageStats {
  getByIdsCalls: number;
  getByIdsTotal: number;
  upsertCalls: number;
  upsertTotal: number;
  receiptCalls: number;
  recordCalls: number;
  loseNextConfirmation: boolean;
}

const emptyStats = (): StorageStats => ({
  getByIdsCalls: 0,
  getByIdsTotal: 0,
  upsertCalls: 0,
  upsertTotal: 0,
  receiptCalls: 0,
  recordCalls: 0,
  loseNextConfirmation: false,
});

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

function mergeMap<V>(target: Map<string, Map<string, V>>, graphId: string, pending: Map<string, V>): void {
  if (pending.size === 0) return;
  const inner = target.get(graphId) ?? new Map<string, V>();
  target.set(graphId, inner);
  for (const [k, v] of pending) inner.set(k, v);
}

function makeTx(
  stats: StorageStats,
  committedRows: Map<string, Justification> | undefined,
  committedReceipts: Map<string, string> | undefined,
  pendingRows: Map<string, Justification>,
  pendingReceipts: Map<string, string>,
): GraphTransaction {
  return {
    getByIds: (ids) => {
      stats.getByIdsCalls += 1;
      stats.getByIdsTotal += ids.length;
      return Promise.resolve(
        ids.flatMap((id) => {
          const entry = pendingRows.get(id) ?? committedRows?.get(id);
          return entry !== undefined ? [entry] : [];
        }),
      );
    },
    upsert: (items) => {
      stats.upsertCalls += 1;
      stats.upsertTotal += items.length;
      for (const item of items) pendingRows.set(item.id, item);
      return Promise.resolve();
    },
    receipt: (id) => {
      stats.receiptCalls += 1;
      return Promise.resolve(pendingReceipts.get(id) ?? committedReceipts?.get(id));
    },
    record: (id, payload) => {
      stats.recordCalls += 1;
      pendingReceipts.set(id, payload);
      return Promise.resolve();
    },
  };
}

function createStorage() {
  const lock = createQueue();
  const rows = new Map<string, Map<string, Justification>>();
  const receipts = new Map<string, Map<string, string>>();
  const stats = emptyStats();
  const resetStats = () => Object.assign(stats, emptyStats());
  const storage: GraphStorage = {
    async transaction(s, abort, work): Promise<ApplyOutcome> {
      const release = await lock(s.graphId);
      try {
        const pendingRows = new Map<string, Justification>();
        const pendingReceipts = new Map<string, string>();
        await work(makeTx(stats, rows.get(s.graphId), receipts.get(s.graphId), pendingRows, pendingReceipts));
        if (abort.aborted) return { outcome: "rolled_back" };
        mergeMap(rows, s.graphId, pendingRows);
        mergeMap(receipts, s.graphId, pendingReceipts);
        if (!stats.loseNextConfirmation) return { outcome: "committed" };
        stats.loseNextConfirmation = false;
        return { outcome: "unknown" };
      } finally {
        release();
      }
    },
    read: (s) => Promise.resolve([...(rows.get(s.graphId)?.values() ?? [])]),
  };
  return { storage, stats, resetStats };
}

async function setup(storage: GraphStorage): Promise<Graph> {
  const storagePlugin: Plugin = {
    manifest: { version: "0.1.0", id: "test-graph-storage", requires: [], provides: [graphStorage] },
    setup(ctx) {
      ctx.provide(graphStorage, storage);
    },
  };
  const kernel = createKernel({
    plugins: [storagePlugin, createGraph()],
    grants: {
      "test-graph-storage": { read: [], provide: [graphStorage] },
      "system.graph": { read: [graphStorage], provide: [{ ...graph, extensions: GRAPH_EVENTS }] },
    },
  });
  await kernel.start();
  return kernel.use(graph, (svc) => svc);
}

void test("history, targeted retraction and retry use the storage contract", async () => {
  const service = await setup(createStorage().storage);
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
    [{ kind: "revoke", value: { id: "a", revokedAt: "2026-02-01T00:00:00Z" } }],
    signal,
  );
  assert.equal((await service.read(scope, { asOf: "2026-01-15T00:00:00Z" }, signal)).items.length, 2);
  assert.equal((await service.read(scope, { asOf: "2026-02-15T00:00:00Z" }, signal)).items.length, 1);
});

void test("targeted revoke reads and writes only the touched justification in a large graph", async () => {
  const { storage, stats, resetStats } = createStorage();
  const service = await setup(storage);
  const batch = Array.from({ length: 1000 }, (_, i) => ({
    kind: "support",
    value: { id: `j-${String(i)}`, fact: { idx: i }, validFrom: "2026-01-01T00:00:00Z" },
  }));
  assert.deepEqual(await service.apply(scope, "seed-1k", batch, signal), { outcome: "committed" });
  resetStats();
  const rev = [{ kind: "revoke", value: { id: "j-42", revokedAt: "2026-02-01T00:00:00Z" } }];
  assert.deepEqual(await service.apply(scope, "revoke-one", rev, signal), { outcome: "committed" });
  assert.deepEqual(
    [
      stats.getByIdsCalls,
      stats.getByIdsTotal,
      stats.upsertCalls,
      stats.upsertTotal,
      stats.receiptCalls,
      stats.recordCalls,
    ],
    [1, 1, 1, 1, 1, 1],
  );
  for (const [asOf, expected] of [
    ["2026-01-15T00:00:00Z", 1000],
    ["2026-02-15T00:00:00Z", 999],
  ] as const) {
    let page = await service.read(scope, { asOf }, signal);
    assert.equal(page.items.length, 100);
    let total = page.items.length;
    while (page.cursor) {
      page = await service.read(scope, { asOf, cursor: page.cursor, limit: 1000 }, signal);
      assert.ok(page.items.length <= 500);
      total += page.items.length;
    }
    assert.equal(total, expected);
  }
});

void test("retry after unknown matches canonical receipt regardless of key order and rejects malformed commands", async () => {
  const { storage, stats } = createStorage();
  const service = await setup(storage);
  stats.loseNextConfirmation = true;
  const first = [
    { kind: "support", value: { id: "j1", fact: { z: 1, nested: { b: 2, a: 3 } }, validFrom: "2026-01-01T00:00:00Z" } },
  ];
  assert.deepEqual(await service.apply(scope, "canon-1", first, signal), { outcome: "unknown" });
  const reordered = [
    { kind: "support", value: { validFrom: "2026-01-01T00:00:00Z", fact: { nested: { a: 3, b: 2 }, z: 1 }, id: "j1" } },
  ];
  assert.deepEqual(await service.apply(scope, "canon-1", reordered, signal), { outcome: "committed" });
  const bad = [
    {
      kind: "support",
      value: { id: "j2", fact: "x", validFrom: "2026-01-01T00:00:00Z", revokedAt: "2026-01-01T00:00:00Z" },
    },
  ];
  await assert.rejects(
    service.apply(scope, "bad-revoked", bad, signal),
    (err) => typeof err === "object" && err !== null && "outcome" in err && err.outcome === "rolled_back",
  );
});

void test("concurrent identical requests serialize without duplicate supports", async () => {
  const service = await setup(createStorage().storage);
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
