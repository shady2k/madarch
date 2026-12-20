import {
  graphStorage,
  type ApplyOutcome,
  type GraphStorage,
  type GraphTransaction,
  type Justification,
  type Scope,
} from "@madarch/contract-graph";
import { MigrationChecksumMismatchError, storage, type Storage } from "@madarch/contract-storage";
import type { Plugin } from "@madarch/plugin-api";
import * as SQL from "./statements.ts";

type StorageTx = Parameters<Parameters<Storage["transaction"]>[1]>[0];
const LOCK_NAMESPACE = "madarch_graph";

type Snapshot = { readonly revision: string; readonly items: readonly Justification[] };
const MAX_CACHED_GRAPHS = 4;
const MAX_CACHED_ROWS = 20_000;

function toJustification(row: Readonly<Record<string, unknown>>): Justification {
  if (typeof row.id !== "string" || typeof row.valid_from !== "string") {
    throw new Error("Invalid justification row");
  }
  const base: Justification = { id: row.id, fact: row.fact, validFrom: row.valid_from };
  return typeof row.revoked_at === "string" ? { ...base, revokedAt: row.revoked_at } : base;
}

// PostgreSQL returns JSON values, so recursively freezing cannot encounter a cycle.
function freezeJson(value: unknown): void {
  if (value === null || typeof value !== "object") return;
  for (const child of Object.values(value)) freezeJson(child);
  Object.freeze(value);
}

function createSnapshotReader(svc: Storage): GraphStorage["read"] {
  const snapshots = new Map<string, Snapshot>();
  const loading = new Map<string, Promise<readonly Justification[]>>();
  const read = async (graphId: string, signal: AbortSignal) => {
    const cached = snapshots.get(graphId);
    // The revision and any replacement rows come from the same PostgreSQL statement snapshot.
    const result = await svc.transaction(signal, async (tx): Promise<Snapshot> => {
      const { rows } = await tx.query(SQL.READ_SNAPSHOT, [graphId, cached?.revision ?? null]);
      const [first] = rows;
      if (typeof first?.revision !== "string") throw new Error("Invalid graph revision");
      const { revision } = first;
      if (cached?.revision === revision) return cached;
      const items = first.id === null ? [] : rows.map(toJustification);
      freezeJson(items);
      return { revision, items };
    });
    if (result.outcome !== "committed") throw new Error("Graph read failed");
    signal.throwIfAborted();
    snapshots.delete(graphId);
    if (result.value.items.length <= MAX_CACHED_ROWS) snapshots.set(graphId, result.value);
    const oldest = snapshots.keys().next().value;
    if (oldest !== undefined && snapshots.size > MAX_CACHED_GRAPHS) snapshots.delete(oldest);
    return result.value.items;
  };
  return async ({ graphId }, signal) => {
    // Let a cold read populate the cache, then check the revision with this caller's own transaction.
    const initial = loading.get(graphId);
    if (initial) await initial.catch(() => undefined);
    signal.throwIfAborted();
    const result = read(graphId, signal);
    if (initial || snapshots.has(graphId)) return result;
    loading.set(graphId, result);
    try {
      return await result;
    } finally {
      loading.delete(graphId);
    }
  };
}

function makeGraphTx(tx: StorageTx, graphId: string): GraphTransaction {
  return {
    async getByIds(ids) {
      if (ids.length === 0) return [];
      const res = await tx.query(SQL.SELECT_BY_IDS, [graphId, [...ids]]);
      return res.rows.map(toJustification);
    },
    async upsert(items) {
      if (items.length === 0) return;
      const ids = items.map((item) => item.id);
      const facts = items.map((item) => JSON.stringify(item.fact));
      const validFroms = items.map((item) => item.validFrom);
      const revokedAts = items.map((item) => item.revokedAt ?? null);
      await tx.query(SQL.UPSERT_BATCH, [graphId, ids, facts, validFroms, revokedAts]);
    },
    async receipt(requestId) {
      const res = await tx.query(SQL.SELECT_RECEIPT, [graphId, requestId]);
      const payload = res.rows[0]?.payload;
      return typeof payload === "string" ? payload : undefined;
    },
    async record(requestId, payload) {
      await tx.query(SQL.INSERT_RECEIPT, [graphId, requestId, payload]);
    },
  };
}

function isRolledBackError(cause: unknown): cause is Error {
  return cause instanceof Error && (cause as { outcome?: unknown }).outcome === "rolled_back";
}

function createPgGraphStorage(svc: Storage): GraphStorage {
  return {
    async transaction(
      scope: Scope,
      signal: AbortSignal,
      work: (tx: GraphTransaction) => Promise<void>,
    ): Promise<ApplyOutcome> {
      const res = await svc.transaction(signal, async (tx) => {
        await tx.query(SQL.LOCK_GRAPH, [LOCK_NAMESPACE, scope.graphId]);
        await work(makeGraphTx(tx, scope.graphId));
      });
      if (res.outcome === "committed") return { outcome: "committed" };
      if (res.outcome === "unknown") return { outcome: "unknown" };
      if (isRolledBackError(res.cause)) throw res.cause;
      return { outcome: "rolled_back" };
    },
    read: createSnapshotReader(svc),
    async readNodes({ graphId }, nodeType, signal) {
      const res = await svc.transaction(signal, async (tx) => {
        const out = await tx.query(SQL.SELECT_NODES, [graphId, nodeType]);
        return out.rows.map(toJustification);
      });
      if (res.outcome !== "committed") throw new Error("Graph read failed");
      return res.value;
    },
    async getByIds(scope: Scope, ids: readonly string[], signal: AbortSignal): Promise<readonly Justification[]> {
      if (ids.length === 0) return [];
      const res = await svc.transaction(signal, async (tx) => {
        const out = await tx.query(SQL.SELECT_BY_IDS, [scope.graphId, [...ids]]);
        return out.rows.map(toJustification);
      });
      if (res.outcome !== "committed") throw new Error("Graph read failed");
      return res.value;
    },
  };
}

export function createPostgresGraphStorage(): Plugin {
  return {
    manifest: { id: "graph-storage-postgres", requires: [storage.name], provides: [graphStorage.name] },
    async setup(ctx) {
      const svc = ctx.get(storage);
      if (!svc) throw new Error("Storage service unavailable");
      try {
        await svc.migrate(SQL.MIGRATION_ID, SQL.MIGRATION_CHECKSUM, async (tx) => {
          await tx.query(SQL.CREATE_JUSTIFICATIONS_DDL);
          await tx.query(SQL.CREATE_RECEIPTS_DDL);
        });
        await svc.migrate(SQL.REVISION_MIGRATION_ID, SQL.REVISION_MIGRATION_CHECKSUM, async (tx) => {
          await tx.query(SQL.CREATE_REVISIONS_DDL);
          await tx.query(SQL.CREATE_REVISION_FUNCTION_DDL);
          await tx.query(SQL.TRACK_INSERT_DDL);
          await tx.query(SQL.TRACK_UPDATE_DDL);
          await tx.query(SQL.TRACK_DELETE_DDL);
          await tx.query(SQL.INDEX_NODE_TYPE_DDL);
        });
      } catch (error) {
        if (error instanceof MigrationChecksumMismatchError) throw error;
        throw new Error("Graph storage migration failed", { cause: error });
      }
      ctx.provide(graphStorage, createPgGraphStorage(svc));
    },
  };
}
