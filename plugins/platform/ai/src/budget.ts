import { AiError, type AiBudget, type AiPolicy } from "@madarch/contract-ai";

import type { SessionRuntime } from "./state.ts";
export async function resolvePolicyAndDriver(
  { store, providers }: SessionRuntime,
  workspaceId: string,
  signal: AbortSignal,
) {
  if (!store) throw new AiError("ai_disabled", "AI storage not configured");
  const policy = await store.loadPolicy(workspaceId, signal);
  if (!policy || !policy.enabled || !policy.profileId || !policy.driverId) {
    throw new AiError("ai_disabled", "AI is disabled for this workspace");
  }
  const driver = providers.get(policy.driverId);
  if (!driver) throw new AiError("provider_unavailable", "AI provider not installed");
  return { store, policy, profileId: policy.profileId, driver };
}
const DEFAULT_CAP: AiBudget = Object.freeze({ maxTurns: 24, maxTokens: 24_000, timeoutMs: 120_000 });
function posInt(value: number | undefined, fallback: number, label: string): number {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new AiError("invalid_budget", `Invalid AI budget ${label}`);
  }
  return value;
}
function clamp(req: number, cap: number, pol?: number): number {
  const base = Math.min(req, cap);
  return pol !== undefined && Number.isSafeInteger(pol) && pol > 0 ? Math.min(base, pol) : base;
}
export function resolveBudget(requested: Partial<AiBudget> | undefined, policy: AiPolicy): AiBudget {
  return Object.freeze({
    maxTurns: boundField(requested, policy, "maxTurns"),
    maxTokens: boundField(requested, policy, "maxTokens"),
    timeoutMs: boundField(requested, policy, "timeoutMs"),
  });
}
function boundField(req: Partial<AiBudget> | undefined, policy: AiPolicy, key: keyof AiBudget) {
  const cap = DEFAULT_CAP[key];
  return clamp(posInt(req?.[key], cap, key), cap, policy[key]);
}
