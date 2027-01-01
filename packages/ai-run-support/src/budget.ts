import { AiError } from "@madarch/contract-ai";
import type * as A from "@madarch/contract-ai";
type Deps = Readonly<{ store: A.AiStore | undefined; providers: ReadonlyMap<string, A.AiProvider> }>;
export async function resolvePolicyAndDriver({ store, providers }: Deps, ws: string, signal: AbortSignal) {
  if (!store) throw new AiError("ai_disabled", "AI storage not configured");
  const policy = await store.loadPolicy(ws, signal);
  if (!policy?.enabled || !policy.profileId || !policy.driverId)
    throw new AiError("ai_disabled", "AI is disabled for this workspace");
  const driver = providers.get(policy.driverId);
  if (!driver) throw new AiError("provider_unavailable", "AI provider not installed");
  return { store, policy, profileId: policy.profileId, driver };
}
const DEFAULT_CAP: A.AiBudget = Object.freeze({ maxTokens: 24_000, timeoutMs: 900_000 });
const posInt = (v: number | undefined, fb: number, lbl: string): number => {
  if (v === undefined) return fb;
  if (!Number.isSafeInteger(v) || v < 1) throw new AiError("invalid_budget", `Invalid AI budget ${lbl}`);
  return v;
};
const bound = (req: number | undefined, cap: number, pol?: number): number => {
  const base = Math.min(posInt(req, cap, "limit"), cap);
  return pol !== undefined && Number.isSafeInteger(pol) && pol > 0 ? Math.min(base, pol) : base;
};
export const resolveBudget = (req: Partial<A.AiBudget> | undefined, policy: A.AiPolicy): A.AiBudget => {
  const maxTurns = req?.maxTurns ?? policy.maxTurns;
  return Object.freeze({
    maxTokens: bound(req?.maxTokens, DEFAULT_CAP.maxTokens, policy.maxTokens),
    timeoutMs: bound(req?.timeoutMs, posInt(policy.timeoutMs, DEFAULT_CAP.timeoutMs, "timeoutMs")),
    ...(maxTurns !== undefined ? { maxTurns: posInt(maxTurns, 1, "maxTurns") } : {}),
  });
};
export async function settle(store: A.AiStore, ws: string, id: string, usage: A.AiUsage) {
  const ac = new AbortController();
  const t = setTimeout(() => {
    ac.abort();
  }, 5_000).unref();
  try {
    await store.settle({ workspaceId: ws, reservationId: id, usage }, ac.signal);
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(t);
  }
}
const cancelOut = (code: A.AiErrorCode | undefined, sig: AbortSignal): { out: A.AiRunOutcome; reason: string } =>
  code === "cancelled" || code === "access_revoked" || sig.aborted
    ? { out: "cancelled", reason: code ?? "cancelled" }
    : { out: "failed", reason: code ?? "provider_error" };
const pickRaw = (r: A.AiRunResult | undefined, code: A.AiErrorCode | undefined, sig: AbortSignal) =>
  r ? { out: r.outcome, ...(r.reason ? { reason: r.reason } : {}) } : cancelOut(code, sig);
export const mergeOut = (
  raw: A.AiRunResult | undefined,
  err: unknown,
  obsFail: boolean,
  sig: AbortSignal,
  stop?: string,
) => {
  const code = err instanceof AiError ? err.code : undefined;
  if (raw?.reason === "cleanup_failed" || code === "cleanup_failed")
    return { out: "failed" as const, reason: "cleanup_failed" };
  if (obsFail) return { out: "failed" as const, reason: "observer_error" };
  return stop === "token_budget_exceeded" ? { out: "cancelled" as const, reason: stop } : pickRaw(raw, code, sig);
};
