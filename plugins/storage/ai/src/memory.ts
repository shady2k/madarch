import {
  aiStore,
  type AiPolicy,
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

const reqKey = (workspaceId: string, requestId: string): string => `${workspaceId}\0${requestId}`;

function createMemoryAiStore(policies: readonly AiPolicy[] = []): AiStore {
  const policyMap = new Map(policies.map((p) => [p.workspaceId, Object.freeze({ ...p })]));
  const reservations = new Map<string, Reservation>();
  const usedByRequest = new Map<string, number>();
  return {
    loadPolicy(workspaceId, signal) {
      signal.throwIfAborted();
      return Promise.resolve(policyMap.get(workspaceId));
    },
    reserve(input: AiReserveInput, signal): Promise<AiReserveResult> {
      signal.throwIfAborted();
      const key = reqKey(input.workspaceId, input.requestId);
      const used = usedByRequest.get(key) ?? 0;
      if (reservations.has(input.reservationId)) {
        return Promise.resolve({ outcome: "reserved", remainingTokens: Math.max(0, input.limitTokens - used) });
      }
      if (used + input.tokens > input.limitTokens) {
        return Promise.resolve({ outcome: "exceeded", remainingTokens: Math.max(0, input.limitTokens - used) });
      }
      reservations.set(input.reservationId, {
        workspaceId: input.workspaceId,
        requestId: input.requestId,
        reservedTokens: input.tokens,
      });
      usedByRequest.set(key, used + input.tokens);
      return Promise.resolve({ outcome: "reserved", remainingTokens: input.limitTokens - (used + input.tokens) });
    },
    settle(input: AiSettleInput, signal) {
      signal.throwIfAborted();
      const item = reservations.get(input.reservationId);
      if (!item || item.workspaceId !== input.workspaceId) return Promise.resolve();
      const prev = item.settledTokens ?? item.reservedTokens;
      const next = input.usage.kind === "reported" ? input.usage.totalTokens : item.reservedTokens;
      item.settledTokens = next;
      const key = reqKey(item.workspaceId, item.requestId);
      usedByRequest.set(key, Math.max(0, (usedByRequest.get(key) ?? 0) - prev + next));
      return Promise.resolve();
    },
  };
}

export function createMemoryAiStorage(policies: readonly AiPolicy[] = []): Plugin {
  return {
    manifest: { id: "ai-storage-memory", requires: [], provides: [aiStore.name] },
    setup(ctx) {
      ctx.provide(aiStore, createMemoryAiStore(policies));
    },
  };
}
