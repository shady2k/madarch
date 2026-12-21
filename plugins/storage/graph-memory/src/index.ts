import type { Plugin } from "@madarch/plugin-api";
import { graphStorage, type GraphStorage, type GraphTransaction, type Justification } from "@madarch/contract-graph";

export interface MemoryGraphSeed {
  readonly graphId: string;
  readonly items: readonly Justification[];
}

function createGraphLock() {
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

function mergeInto<V>(targetMap: Map<string, Map<string, V>>, graphId: string, pending: Map<string, V>): void {
  if (pending.size === 0) return;
  let inner = targetMap.get(graphId);
  if (!inner) {
    inner = new Map<string, V>();
    targetMap.set(graphId, inner);
  }
  for (const [k, v] of pending) inner.set(k, v);
}

function makeTx(
  committedRows: Map<string, Justification> | undefined,
  committedReceipts: Map<string, string> | undefined,
  pendingRows: Map<string, Justification>,
  pendingReceipts: Map<string, string>,
): GraphTransaction {
  return {
    getByIds: (ids) => {
      const found: Justification[] = [];
      for (const id of ids) {
        const entry = pendingRows.get(id) ?? committedRows?.get(id);
        if (entry !== undefined) found.push(entry);
      }
      return Promise.resolve(found);
    },
    upsert: (items) => {
      for (const item of items) pendingRows.set(item.id, item);
      return Promise.resolve();
    },
    receipt: (id) => Promise.resolve(pendingReceipts.get(id) ?? committedReceipts?.get(id)),
    record: (id, payload) => {
      pendingReceipts.set(id, payload);
      return Promise.resolve();
    },
  };
}

function createMemoryStorage(seed?: MemoryGraphSeed): GraphStorage {
  const acquire = createGraphLock();
  const rows = new Map<string, Map<string, Justification>>();
  const receipts = new Map<string, Map<string, string>>();
  if (seed && seed.items.length > 0) {
    rows.set(seed.graphId, new Map(seed.items.map((item) => [item.id, item])));
  }
  return {
    async transaction(scope, signal, work) {
      const release = await acquire(scope.graphId);
      try {
        const pendingRows = new Map<string, Justification>();
        const pendingReceipts = new Map<string, string>();
        await work(makeTx(rows.get(scope.graphId), receipts.get(scope.graphId), pendingRows, pendingReceipts));
        if (signal.aborted) return { outcome: "rolled_back" };
        mergeInto(rows, scope.graphId, pendingRows);
        mergeInto(receipts, scope.graphId, pendingReceipts);
        return { outcome: "committed" };
      } finally {
        release();
      }
    },
    read: (scope) => Promise.resolve([...(rows.get(scope.graphId)?.values() ?? [])]),
    getByIds: (scope, ids) => {
      const bucket = rows.get(scope.graphId);
      const out: Justification[] = [];
      if (bucket) {
        for (const id of ids) {
          const entry = bucket.get(id);
          if (entry !== undefined) out.push(entry);
        }
      }
      return Promise.resolve(out);
    },
  };
}

export function createMemoryGraphStorage(seed?: MemoryGraphSeed): Plugin {
  const store = createMemoryStorage(seed);
  return {
    manifest: { id: "graph-storage-memory", requires: [], provides: [graphStorage.name] },
    setup(ctx) {
      ctx.provide(graphStorage, store);
    },
  };
}
