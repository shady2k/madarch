import {
  aiStore,
  type AiPolicy,
  type AiPreset,
  type AiReserveInput,
  type AiReserveResult,
  type AiSettleInput,
  type AiStore,
} from "@madarch/contract-ai";
import {
  MigrationChecksumMismatchError,
  storage,
  type Storage,
  type StorageTransaction,
} from "@madarch/contract-storage";
import type { Plugin } from "@madarch/plugin-api";
import * as SQL from "./statements.ts";

export { createMemoryAiStorage } from "./memory.ts";

const LOCK_NS = "madarch_ai";
type Row = Awaited<ReturnType<StorageTransaction["query"]>>["rows"][number];
type SqlParameter = string | number | boolean | null;

const optStr = (v: Row[string]): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const optPos = (v: Row[string]): number | undefined =>
  typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : undefined;
const nullable = <T>(v: T | undefined): T | null => (v === undefined ? null : v);

function policyParams(p: AiPolicy): readonly SqlParameter[] {
  const ws = optStr(p.workspaceId);
  if (!ws || typeof p.enabled !== "boolean") throw new Error("Invalid AI policy");
  return [
    ws,
    p.enabled,
    nullable(optStr(p.profileId)),
    nullable(optStr(p.driverId)),
    nullable(optStr(p.presetId)),
    nullable(optStr(p.model)),
    nullable(optStr(p.thoughtLevel)),
    nullable(optPos(p.maxTurns)),
    nullable(optPos(p.maxTokens)),
    nullable(optPos(p.timeoutMs)),
  ];
}

function presetParams(p: AiPreset): readonly SqlParameter[] {
  const id = optStr(p.id);
  const ws = optStr(p.workspaceId);
  const name = optStr(p.name);
  const profileId = optStr(p.profileId);
  const timeoutMs = optPos(p.timeoutMs);
  if (!id || !ws || !name || !profileId || !timeoutMs) throw new Error("Invalid AI preset");
  return [
    id,
    ws,
    name,
    profileId,
    nullable(optStr(p.model)),
    nullable(optStr(p.thoughtLevel)),
    timeoutMs,
    nullable(optPos(p.maxTurns)),
  ];
}

function presetExtras(row: Row): Pick<AiPreset, "model" | "thoughtLevel" | "maxTurns"> {
  const model = optStr(row.model);
  const thoughtLevel = optStr(row.thought_level);
  const maxTurns = optPos(row.max_turns);
  return {
    ...(model ? { model } : {}),
    ...(thoughtLevel ? { thoughtLevel } : {}),
    ...(maxTurns !== undefined ? { maxTurns } : {}),
  };
}

function toPreset(row: Row): AiPreset {
  const [id, workspaceId, name, profileId] = [
    optStr(row.id),
    optStr(row.workspace_id),
    optStr(row.name),
    optStr(row.profile_id),
  ];
  if (!id || !workspaceId || !name || !profileId) throw new Error("Invalid AI preset row");
  return Object.freeze({
    id,
    workspaceId,
    name,
    profileId,
    timeoutMs: optPos(row.timeout_ms) ?? 900_000,
    ...presetExtras(row),
  });
}

async function syncPolicies(svc: Storage, policies: readonly AiPolicy[], signal: AbortSignal): Promise<void> {
  const res = await svc.transaction(signal, async (tx) => {
    for (const policy of policies) await tx.query(SQL.SEED_POLICY, policyParams(policy));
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

function policySelection(
  row: Row,
): Partial<Pick<AiPolicy, "profileId" | "driverId" | "presetId" | "model" | "thoughtLevel">> {
  const profileId = optStr(row.profile_id);
  const driverId = optStr(row.driver_id);
  const presetId = optStr(row.preset_id);
  const model = optStr(row.model);
  const thoughtLevel = optStr(row.thought_level);
  return {
    ...(profileId ? { profileId } : {}),
    ...(driverId ? { driverId } : {}),
    ...(presetId ? { presetId } : {}),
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

async function settlePg(svc: Storage, input: AiSettleInput, signal: AbortSignal): Promise<void> {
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
}

async function runTx<T>(
  svc: Storage,
  signal: AbortSignal,
  msg: string,
  fn: (tx: Parameters<Parameters<Storage["transaction"]>[1]>[0]) => Promise<T>,
): Promise<T> {
  const res = await svc.transaction(signal, fn);
  if (res.outcome !== "committed") throw new Error(msg);
  return res.value;
}

function createPgAiStore(svc: Storage): AiStore {
  return {
    loadPolicy: (ws, signal) =>
      runTx(svc, signal, "AI policy load failed", async (tx) => {
        const { rows } = await tx.query(SQL.SELECT_POLICY, [ws]);
        return rows[0] ? toPolicy(rows[0]) : undefined;
      }),
    savePolicy: (policy, signal) =>
      runTx(svc, signal, "AI policy save failed", async (tx) => {
        await tx.query(SQL.UPSERT_POLICY, policyParams(policy));
      }),
    listPresets: (ws, signal) =>
      runTx(svc, signal, "AI preset list failed", async (tx) =>
        (await tx.query(SQL.SELECT_PRESETS, [ws])).rows.map((row) => toPreset(row)),
      ),
    savePreset: (preset, signal) =>
      runTx(svc, signal, "AI preset save failed", async (tx) => {
        await tx.query(SQL.UPSERT_PRESET, presetParams(preset));
      }),
    deletePreset: (ws, presetId, signal) =>
      runTx(svc, signal, "AI preset delete failed", async (tx) => {
        await tx.query(SQL.DELETE_PRESET, [ws, presetId]);
      }),
    reserve: (input, signal) => reservePg(svc, input, signal),
    settle: (input, signal) => settlePg(svc, input, signal),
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
        await svc.migrate(SQL.MIGRATION_V3_ID, SQL.MIGRATION_V3_CHECKSUM, async (tx) => {
          await tx.query(SQL.ALTER_POLICIES_V3_DDL);
          await tx.query(SQL.CREATE_PRESETS_DDL);
          await tx.query(SQL.INDEX_PRESETS_DDL);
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
