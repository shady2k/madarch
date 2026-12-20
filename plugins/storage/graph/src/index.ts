import {
  graphStorage,
  type ApplyOutcome,
  type GraphStorage,
  type GraphTransaction,
  type Justification,
  type Scope,
} from "@madarch/contract-graph";
import { storage, type Storage } from "@madarch/contract-storage";
import type { Plugin } from "@madarch/plugin-api";
import * as SQL from "./statements.ts";

type StorageTx = Parameters<Parameters<Storage["transaction"]>[1]>[0];
const LOCK_NAMESPACE = "madarch_graph";

function toJustification(row: Readonly<Record<string, unknown>>): Justification {
  if (typeof row.id !== "string" || typeof row.valid_from !== "string") {
    throw new Error("Invalid justification row");
  }
  const base: Justification = { id: row.id, fact: row.fact, validFrom: row.valid_from };
  return typeof row.revoked_at === "string" ? { ...base, revokedAt: row.revoked_at } : base;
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
    async read(scope: Scope, signal: AbortSignal): Promise<readonly Justification[]> {
      const res = await svc.transaction(signal, async (tx) => {
        const out = await tx.query(SQL.SELECT_ALL, [scope.graphId]);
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
      } catch (error) {
        if (error instanceof Error && error.message.startsWith("Migration checksum mismatch:")) {
          throw new Error(error.message);
        }
        throw new Error("Graph storage migration failed");
      }
      ctx.provide(graphStorage, createPgGraphStorage(svc));
    },
  };
}
