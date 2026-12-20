import { AiError, type AiBudget, type AiPolicy, type AiProvider, type AiStore } from "@madarch/contract-ai";

export async function resolvePolicyAndDriver(
  store: AiStore | undefined,
  providers: ReadonlyMap<string, AiProvider>,
  workspaceId: string,
  signal: AbortSignal,
) {
  if (!store) throw new AiError("ai_disabled", "AI storage not configured");
  const policy = await store.loadPolicy(workspaceId, signal);
  if (!policy || !policy.enabled || !policy.profileId || !policy.driverId) {
    throw new AiError("ai_disabled", "AI is disabled for this workspace");
  }
  const driver = providers.get(policy.driverId);
  if (!driver) throw new AiError("provider_unavailable", `AI provider not installed: ${policy.driverId}`);
  return { store, policy, profileId: policy.profileId, driver };
}

const DEFAULT_CAP: AiBudget = Object.freeze({ maxTurns: 24, maxTokens: 24_000, timeoutMs: 120_000 });

const CONSUMER_CAPS: Readonly<Record<string, AiBudget>> = Object.freeze({
  "fill.agent": DEFAULT_CAP,
});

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

export function resolveBudget(
  consumerId: string,
  requested: Partial<AiBudget> | undefined,
  policy: AiPolicy,
): AiBudget {
  const cap = CONSUMER_CAPS[consumerId] ?? DEFAULT_CAP;
  return Object.freeze({
    maxTurns: clamp(posInt(requested?.maxTurns, cap.maxTurns, "maxTurns"), cap.maxTurns, policy.maxTurns),
    maxTokens: clamp(posInt(requested?.maxTokens, cap.maxTokens, "maxTokens"), cap.maxTokens, policy.maxTokens),
    timeoutMs: clamp(posInt(requested?.timeoutMs, cap.timeoutMs, "timeoutMs"), cap.timeoutMs, policy.timeoutMs),
  });
}
