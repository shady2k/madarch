import {
  AiError,
  type AiBudget,
  type AiOpenInput,
  type AiProvider,
  type AiProviderSession,
  type AiSession,
  type AiStore,
  type AiTurnInput,
  type AiTurnResult,
  type AiUsage,
} from "@madarch/contract-ai";
import { assertAccessValid, isAccessValid, requireAccess, watchAccess, type AccessSnapshot, type AiHost } from "./access.ts";
import { resolveBudget } from "./budget.ts";

interface SessionRuntime {
  readonly host: AiHost;
  readonly store: AiStore | undefined;
  readonly providers: ReadonlyMap<string, AiProvider>;
  readonly lifecycle: AbortSignal;
}

type SessionState = {
  readonly consumerId: string;
  readonly requestId: string;
  readonly snap: AccessSnapshot;
  readonly budget: AiBudget;
  readonly store: AiStore;
  readonly host: AiHost;
  readonly provider: AiProviderSession;
  readonly sessionAc: AbortController;
  readonly deadline: AbortSignal;
  readonly lifecycle: AbortSignal;
  readonly unsubscribe: () => void;
  turnsUsed: number;
  tokensUsed: number;
  seq: number;
  stopped: boolean;
  closed: boolean;
};

function checkReady(st: SessionState, callSignal: AbortSignal): AbortSignal {
  if (st.closed || st.stopped) throw new AiError("budget_exceeded", "AI session is closed or stopped");
  assertAccessValid(st.host, st.snap);
  const combined = AbortSignal.any([st.lifecycle, st.sessionAc.signal, st.deadline, callSignal]);
  if (combined.aborted) {
    throw new AiError(isAccessValid(st.host, st.snap) ? "cancelled" : "access_revoked", "AI turn cancelled");
  }
  if (st.turnsUsed >= st.budget.maxTurns) {
    st.stopped = true;
    throw new AiError("budget_exceeded", "AI turn budget exceeded");
  }
  return combined;
}

async function settleUsage(st: SessionState, reservationId: string, usage: AiUsage): Promise<void> {
  await st.store.settle({ workspaceId: st.snap.workspaceId, reservationId, usage }, AbortSignal.timeout(5_000));
  if (usage.kind === "reported") {
    st.tokensUsed += usage.totalTokens;
    return;
  }
  st.tokensUsed = st.budget.maxTokens;
  st.stopped = true;
}

async function executeTurn(st: SessionState, input: AiTurnInput, callSignal: AbortSignal): Promise<AiTurnResult> {
  const signal = checkReady(st, callSignal);
  const remaining = st.budget.maxTokens - st.tokensUsed;
  if (remaining < 1) {
    st.stopped = true;
    throw new AiError("budget_exceeded", "AI token budget exhausted");
  }
  const reservationId = `${st.requestId}:t${String(++st.seq)}:${crypto.randomUUID()}`;
  const res = await st.store.reserve(
    {
      workspaceId: st.snap.workspaceId,
      consumerId: st.consumerId,
      requestId: st.requestId,
      reservationId,
      tokens: remaining,
      limitTokens: st.budget.maxTokens,
    },
    signal,
  );
  if (res.outcome !== "reserved") {
    st.stopped = true;
    throw new AiError("budget_exceeded", "AI token reservation exceeded");
  }
  return dispatchTurn(st, input, reservationId, remaining, signal);
}

const isAlreadySettled = (err: unknown): boolean =>
  err instanceof AiError && (err.code === "access_revoked" || err.code === "cancelled") && err.usage !== undefined;

async function dispatchTurn(
  st: SessionState,
  input: AiTurnInput,
  reservationId: string,
  maxTotalTokens: number,
  signal: AbortSignal,
): Promise<AiTurnResult> {
  try {
    const result = await st.provider.turn(input, { maxTotalTokens }, signal);
    st.turnsUsed += 1;
    await settleUsage(st, reservationId, result.usage);
    assertAccessValid(st.host, st.snap);
    if (signal.aborted) throw new AiError("cancelled", "AI turn cancelled", result.usage);
    return result;
  } catch (err) {
    if (!isAlreadySettled(err)) {
      const usage: AiUsage = err instanceof AiError && err.usage ? err.usage : { kind: "unknown" };
      await settleUsage(st, reservationId, usage);
    }
    throw err;
  }
}

function buildSession(st: SessionState): AiSession {
  return {
    turn: (turnInput, turnSignal) => executeTurn(st, turnInput, turnSignal),
    async close() {
      if (st.closed) return;
      st.closed = true;
      st.unsubscribe();
      st.sessionAc.abort(new AiError("cancelled", "AI session closed"));
      await st.provider.close();
    },
  };
}

async function resolvePolicyAndDriver(rt: SessionRuntime, workspaceId: string, signal: AbortSignal) {
  if (!rt.store) throw new AiError("ai_disabled", "AI storage not configured");
  const policy = await rt.store.loadPolicy(workspaceId, signal);
  if (!policy || !policy.enabled || !policy.profileId || !policy.driverId) {
    throw new AiError("ai_disabled", "AI is disabled for this workspace");
  }
  const driver = rt.providers.get(policy.driverId);
  if (!driver) throw new AiError("provider_unavailable", `AI provider not installed: ${policy.driverId}`);
  return { store: rt.store, policy, profileId: policy.profileId, driver };
}

function makeState(
  rt: SessionRuntime,
  base: Pick<SessionState, "consumerId" | "requestId" | "snap" | "budget" | "store" | "provider" | "sessionAc" | "deadline" | "unsubscribe">,
): SessionState {
  return { ...base, host: rt.host, lifecycle: rt.lifecycle, turnsUsed: 0, tokensUsed: 0, seq: 0, stopped: false, closed: false };
}

export async function openManagedSession(
  rt: SessionRuntime,
  consumerId: string,
  input: AiOpenInput,
  signal: AbortSignal,
): Promise<AiSession> {
  const snap = requireAccess(rt.host);
  const openSignal = AbortSignal.any([rt.lifecycle, signal]);
  if (openSignal.aborted) throw new AiError("cancelled", "AI open cancelled");
  const { store, policy, profileId, driver } = await resolvePolicyAndDriver(rt, snap.workspaceId, openSignal);
  const budget = resolveBudget(consumerId, input.budget, policy);
  const [sessionAc, deadline] = [new AbortController(), AbortSignal.timeout(budget.timeoutMs)];
  const unsubscribe = watchAccess(rt.host, snap, () => {
    sessionAc.abort(new AiError("access_revoked", "AI access revoked"));
  });
  try {
    const provider = await driver.open(
      { profileId, instructions: input.instructions, tools: input.tools },
      AbortSignal.any([openSignal, sessionAc.signal, deadline]),
    );
    return buildSession(
      makeState(rt, { consumerId, requestId: input.requestId, snap, budget, store, provider, sessionAc, deadline, unsubscribe }),
    );
  } catch (err) {
    unsubscribe();
    throw err;
  }
}
