import {
  AiError,
  type AiOpenInput,
  type AiSession,
  type AiTurnInput,
  type AiTurnResult,
  type AiUsage,
} from "@madarch/contract-ai";
import { assertAccessValid, isAccessValid, requireAccess, watchAccess } from "./access.ts";
import { resolveBudget, resolvePolicyAndDriver } from "./budget.ts";
import { createSessionHandle, type SessionRuntime, type SessionState } from "./state.ts";

function checkReady(st: SessionState, callSignal: AbortSignal): AbortSignal {
  if (st.closed || st.stopped) throw new AiError("budget_exceeded", "AI session is closed or stopped");
  assertAccessValid(st.host, st.snap);
  const combined = AbortSignal.any([st.signal, callSignal]);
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

async function settleTurnError(st: SessionState, reservationId: string, err: unknown): Promise<never> {
  const usage: AiUsage = err instanceof AiError && err.usage ? err.usage : { kind: "unknown" };
  if (usage.kind === "unknown" || usage.totalTokens > 0) st.turnsUsed += 1;
  await settleUsage(st, reservationId, usage);
  throw err;
}

async function dispatchTurn(
  st: SessionState,
  input: AiTurnInput,
  reservationId: string,
  maxTotalTokens: number,
  signal: AbortSignal,
): Promise<AiTurnResult> {
  let result: AiTurnResult;
  try {
    result = await st.provider.turn(input, { maxTotalTokens }, signal);
  } catch (err) {
    return await settleTurnError(st, reservationId, err);
  }
  st.turnsUsed += 1;
  await settleUsage(st, reservationId, result.usage);
  if (result.usage.kind === "unknown") {
    throw new AiError("usage_unknown", "AI provider did not report token usage", result.usage);
  }
  if (result.usage.totalTokens > maxTotalTokens || st.tokensUsed > st.budget.maxTokens) {
    st.stopped = true;
    throw new AiError("budget_exceeded", "AI provider exceeded reserved token budget", result.usage);
  }
  assertAccessValid(st.host, st.snap);
  if (signal.aborted) throw new AiError("cancelled", "AI turn cancelled", result.usage);
  return result;
}

type RunHandlers = Parameters<NonNullable<AiSession["run"]>>[1];

async function stepSessionTurn(
  st: SessionState,
  next: AiTurnInput,
  handlers: RunHandlers,
  callSignal: AbortSignal,
  sig: AbortSignal,
): Promise<AiTurnInput | undefined> {
  const { output } = await executeTurn(st, next, callSignal);
  if (output.kind === "toolCall") {
    const value = await handlers.onToolCall(output.callId, output.name, output.input, sig);
    return { kind: "toolResult", callId: output.callId, value };
  }
  const reply = await handlers.onText(output.text, sig);
  return reply !== undefined ? { kind: "text", text: reply } : undefined;
}

const isBudgetStopErr = (err: unknown): err is AiError =>
  err instanceof AiError && (err.code === "budget_exceeded" || err.code === "usage_unknown");

async function runSessionTurns(
  st: SessionState,
  initialText: string,
  handlers: RunHandlers,
  callSignal: AbortSignal,
): Promise<void> {
  const sig = AbortSignal.any([st.signal, callSignal]);
  let next: AiTurnInput | undefined = { kind: "text", text: initialText };
  try {
    for (let i = 0; i < st.budget.maxTurns && next; i++) {
      sig.throwIfAborted();
      next = await stepSessionTurn(st, next, handlers, callSignal, sig);
    }
    if (next) handlers.onStop?.("Agent turn budget reached");
  } catch (err) {
    if (!isBudgetStopErr(err)) throw err;
    handlers.onStop?.(err.message);
  }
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
  const { store, policy, profileId, driver } = await resolvePolicyAndDriver(
    rt.store,
    rt.providers,
    snap.workspaceId,
    openSignal,
  );
  const budget = resolveBudget(consumerId, input.budget, policy);
  const [sessionAc, deadline] = [new AbortController(), AbortSignal.timeout(budget.timeoutMs)];
  const unsubscribe = watchAccess(rt.host, snap, () => {
    sessionAc.abort(new AiError("access_revoked", "AI access revoked"));
  });
  try {
    const sig = AbortSignal.any([openSignal, sessionAc.signal, deadline]);
    const provider = await driver.open({ profileId, instructions: input.instructions, tools: input.tools }, sig);
    return createSessionHandle(
      rt,
      { consumerId, requestId: input.requestId, snap, budget, store, provider, sessionAc, deadline, unsubscribe },
      executeTurn,
      runSessionTurns,
    );
  } catch (err) {
    unsubscribe();
    throw err;
  }
}
