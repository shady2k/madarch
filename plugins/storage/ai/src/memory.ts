import {
  aiStore,
  type AiPolicy,
  type AiPreset,
  type AiReserveInput,
  type AiReserveResult,
  type AiSettleInput,
  type AiStore,
} from "@madarch/contract-ai";
import type { Plugin } from "@madarch/plugin-api";
type Reservation = {
  readonly workspaceId: string;
  readonly requestId: string;
  readonly reservedTokens: number;
  settledTokens?: number;
};
const reqKey = (ws: string, req: string): string => `${ws}\0${req}`;
const settleTokens = (u: AiSettleInput["usage"], res: number) =>
  u.totalTokens === null ? res : u.status === "complete" ? u.totalTokens : Math.max(res, u.totalTokens);
function settleMem(map: Map<string, Reservation>, totals: Map<string, number>, input: AiSettleInput, s: AbortSignal) {
  s.throwIfAborted();
  const item = map.get(input.reservationId);
  if (!item || item.workspaceId !== input.workspaceId) return Promise.resolve();
  const [prev, next] = [item.settledTokens ?? item.reservedTokens, settleTokens(input.usage, item.reservedTokens)];
  item.settledTokens = next;
  const key = reqKey(item.workspaceId, item.requestId);
  totals.set(key, Math.max(0, (totals.get(key) ?? 0) - prev + next));
  return Promise.resolve();
}
function reserveMem(
  map: Map<string, Reservation>,
  totals: Map<string, number>,
  i: AiReserveInput,
  s: AbortSignal,
): Promise<AiReserveResult> {
  s.throwIfAborted();
  const key = reqKey(i.workspaceId, i.requestId);
  const used = totals.get(key) ?? 0;
  if (map.has(i.reservationId))
    return Promise.resolve({ outcome: "reserved", remainingTokens: Math.max(0, i.limitTokens - used) });
  if (used + i.tokens > i.limitTokens)
    return Promise.resolve({ outcome: "exceeded", remainingTokens: Math.max(0, i.limitTokens - used) });
  map.set(i.reservationId, { workspaceId: i.workspaceId, requestId: i.requestId, reservedTokens: i.tokens });
  totals.set(key, used + i.tokens);
  return Promise.resolve({ outcome: "reserved", remainingTokens: i.limitTokens - (used + i.tokens) });
}
function createMemoryAiStore(policies: readonly AiPolicy[] = []): AiStore {
  const policyMap = new Map(policies.map((p) => [p.workspaceId, Object.freeze({ ...p })]));
  const presetMap = new Map<string, AiPreset>();
  const [reservations, usedByRequest] = [new Map<string, Reservation>(), new Map<string, number>()];
  return {
    loadPolicy: (ws, s) => {
      s.throwIfAborted();
      return Promise.resolve(policyMap.get(ws));
    },
    savePolicy: (policy, s) => {
      s.throwIfAborted();
      policyMap.set(policy.workspaceId, Object.freeze({ ...policy }));
      return Promise.resolve();
    },
    listPresets: (ws, s) => {
      s.throwIfAborted();
      return Promise.resolve([...presetMap.values()].filter((p) => p.workspaceId === ws));
    },
    savePreset: (preset, s) => {
      s.throwIfAborted();
      const existing = presetMap.get(preset.id);
      if (existing && existing.workspaceId !== preset.workspaceId) return Promise.resolve();
      presetMap.set(preset.id, Object.freeze({ ...preset }));
      return Promise.resolve();
    },
    deletePreset: (ws, presetId, s) => {
      s.throwIfAborted();
      const existing = presetMap.get(presetId);
      if (existing?.workspaceId === ws) presetMap.delete(presetId);
      return Promise.resolve();
    },
    reserve: (i, s) => reserveMem(reservations, usedByRequest, i, s),
    settle: (i, s) => settleMem(reservations, usedByRequest, i, s),
  };
}
export function createMemoryAiStorage(policies: readonly AiPolicy[] = []): Plugin {
  return {
    manifest: { version: "1.0.0", id: "ai-storage-memory", requires: [], provides: [aiStore] },
    setup: (ctx) => {
      ctx.provide(aiStore, createMemoryAiStore(policies));
    },
  };
}
