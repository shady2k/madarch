import {
  aiStore,
  type AiPolicy,
  type AiReserveInput,
  type AiReserveResult,
  type AiSettleInput,
  type AiStore,
} from "@madarch/contract-ai";
import { MigrationChecksumMismatchError, storage, type Storage } from "@madarch/contract-storage";
import type { Plugin } from "@madarch/plugin-api";
import * as SQL from "./statements.ts";

export { createMemoryAiStorage } from "./memory.ts";

const LOCK_NS = "madarch_ai";
type Row = Readonly<Record<string, unknown>>;

const optStr = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const optPos = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : undefined;
const nullable = <T>(v: T | undefined): T | null => (v === undefined ? null : v);

function policyParams(p: AiPolicy): readonly unknown[] {
  const ws = optStr(p.workspaceId);
  if (!ws || typeof p.enabled !== "boolean") throw new Error("Invalid AI policy");
  return [
    ws,
    p.enabled,
    nullable(optStr(p.profileId)),
    nullable(optStr(p.driverId)),
    nullable(optStr(p.model)),
    nullable(optStr(p.thoughtLevel)),
    nullable(optPos(p.maxTurns)),
    nullable(optPos(p.maxTokens)),
    nullable(optPos(p.timeoutMs)),
  ];
}

async function syncPolicies(svc: Storage, policies: readonly AiPolicy[], signal: AbortSignal): Promise<void> {
  const res = await svc.transaction(signal, async (tx) => {
    const rows = policies.map((p) => policyParams(p));
    for (const params of rows) await tx.query(SQL.UPSERT_POLICY, params);
    await tx.query(SQL.PRUNE_POLICIES, [rows.map((params) => params[0])]);
  });
  if (res.outcome !== "committed") throw new Error("AI policy sync failed");
}

function toPolicy(row: Row): AiPolicy {
  if (typeof row.workspace_id !== "string" || typeof row.enabled !== "boolean")
    throw new Error("Invalid AI policy row");
  const [maxTurns, maxTokens, timeoutMs] = [optPos(row.max_turns), optPos(row.max_tokens), optPos(row.timeout_ms)];
  return Object.freeze({
    workspaceId: row.workspace_id,
    enabled: row.enabled,
    ...policySelection(row),
    ...(maxTurns !== undefined ? { maxTurns } : {}),
    ...(maxTokens !== undefined ? { maxTokens } : {}),
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
  });
}

function policySelection(row: Row): Partial<Pick<AiPolicy, "profileId" | "driverId" | "model" | "thoughtLevel">> {
  const profileId = optStr(row.profile_id);
  const driverId = optStr(row.driver_id);
  const model = optStr(row.model);
  const thoughtLevel = optStr(row.thought_level);
  return {
    ...(profileId ? { profileId } : {}),
    ...(driverId ? { driverId } : {}),
    ...(model ? { model } : {}),
    ...(thoughtLevel ? { thoughtLevel } : {}),
  };
}

function parseUsed(row: Row | undefined): number {
  const raw = row?.used;
  const num = typeof raw === "bigint" ? Number(raw) : typeof raw === "string" ? Number(raw) : Number(raw ?? 0);
  if (!Number.isSafeInteger(num) || num < 0) throw new Error("Invalid AI budget sum");
  return num;
}

async function reservePg(svc: Storage, input: AiReserveInput, signal: AbortSignal): Promise<AiReserveResult> {
  const res = await svc.transaction(signal, async (tx) => {
    await tx.query(SQL.LOCK_WORKSPACE, [LOCK_NS, input.workspaceId]);
    const existing = await tx.query(SQL.SELECT_RESERVATION, [input.workspaceId, input.reservationId]);
    const used = parseUsed((await tx.query(SQL.SUM_REQUEST_USED, [input.workspaceId, input.requestId])).rows[0]);
    if (existing.rows.length > 0)
      return { outcome: "reserved" as const, remainingTokens: Math.max(0, input.limitTokens - used) };
    if (used + input.tokens > input.limitTokens)
      return { outcome: "exceeded" as const, remainingTokens: Math.max(0, input.limitTokens - used) };
    await tx.query(SQL.INSERT_RESERVATION, [
      input.reservationId,
      input.workspaceId,
      input.consumerId,
      input.requestId,
      input.tokens,
    ]);
    return { outcome: "reserved" as const, remainingTokens: input.limitTokens - (used + input.tokens) };
  });
  if (res.outcome !== "committed") throw new Error("AI budget reservation failed");
  return res.value;
}

function createPgAiStore(svc: Storage): AiStore {
  return {
    async loadPolicy(workspaceId, signal) {
      const res = await svc.transaction(signal, async (tx) => {
        const { rows } = await tx.query(SQL.SELECT_POLICY, [workspaceId]);
        return rows[0] ? toPolicy(rows[0]) : undefined;
      });
      if (res.outcome !== "committed") throw new Error("AI policy load failed");
      return res.value;
    },
    async savePolicy(policy, signal) {
      const res = await svc.transaction(signal, async (tx) => {
        await tx.query(SQL.UPSERT_POLICY, policyParams(policy));
      });
      if (res.outcome !== "committed") throw new Error("AI policy save failed");
    },
    reserve: (input, signal) => reservePg(svc, input, signal),
    async settle(input: AiSettleInput, signal): Promise<void> {
      const res = await svc.transaction(signal, async (tx) => {
        if (input.usage.status === "complete" && input.usage.totalTokens !== null) {
          await tx.query(SQL.SETTLE_REPORTED, [input.workspaceId, input.reservationId, input.usage.totalTokens]);
        } else if (input.usage.status === "partial" && input.usage.totalTokens !== null) {
          await tx.query(SQL.SETTLE_PARTIAL, [input.workspaceId, input.reservationId, input.usage.totalTokens]);
        } else {
          await tx.query(SQL.SETTLE_UNKNOWN, [input.workspaceId, input.reservationId]);
        }
      });
      if (res.outcome !== "committed") throw new Error("AI budget settle failed");
    },
  };
}

export function createPostgresAiStorage(policies: readonly AiPolicy[] = []): Plugin {
  return {
    manifest: { version: "1.0.0", id: "ai-storage-postgres", requires: [storage], provides: [aiStore] },
    async setup(ctx) {
      const svc = ctx.get(storage);
      if (!svc) throw new Error("Storage service unavailable");
      try {
        await svc.migrate(SQL.MIGRATION_ID, SQL.MIGRATION_CHECKSUM, async (tx) => {
          await tx.query(SQL.CREATE_POLICIES_DDL);
          await tx.query(SQL.ALTER_POLICIES_DDL);
          await tx.query(SQL.CREATE_RESERVATIONS_DDL);
          await tx.query(SQL.INDEX_RESERVATIONS_DDL);
        });
      } catch (error) {
        if (error instanceof MigrationChecksumMismatchError) throw error;
        throw new Error("AI storage migration failed", { cause: error });
      }
      await syncPolicies(svc, policies, ctx.signal);
      ctx.provide(aiStore, createPgAiStore(svc));
    },
  };
}
