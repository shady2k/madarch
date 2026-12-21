import { AiError, type AiSession, type AiTurnInput, type AiTurnResult, type AiUsage } from "@madarch/contract-ai";
import { assertAccessValid } from "./access.ts";
import type { SessionState } from "./state.ts";

function checkReady(st: SessionState, callSignal: AbortSignal): AbortSignal {
  if (st.closed || st.stopped) throw new AiError("provider_error", "AI session is closed or stopped");
  assertAccessValid(st.host, st.snap);
  const combined = AbortSignal.any([st.signal, callSignal]);
  if (combined.aborted) throw new AiError("cancelled", "AI turn cancelled");
  if (st.turnsUsed >= st.budget.maxTurns) throw new AiError("budget_exceeded", "AI turn budget exceeded");
  return combined;
}
async function settleUsage(st: SessionState, reservationId: string, usage: AiUsage): Promise<void> {
  const ac = new AbortController();
  const timer = setTimeout(() => {
    ac.abort();
  }, 5_000).unref();
  try {
    await st.store.settle({ workspaceId: st.snap.workspaceId, reservationId, usage }, ac.signal);
  } catch {
    st.stopped = true;
    throw new AiError("provider_error", "AI usage settlement failed", usage);
  } finally {
    clearTimeout(timer);
  }
  if (usage.kind === "reported") st.tokensUsed += usage.totalTokens;
  else st.stopped = true;
}
export async function executeTurn(
  st: SessionState,
  input: AiTurnInput,
  callSignal: AbortSignal,
): Promise<AiTurnResult> {
  const signal = checkReady(st, callSignal);
  const remaining = st.budget.maxTokens - st.tokensUsed;
  if (remaining < 1) throw new AiError("budget_exceeded", "AI token budget exhausted");
  const reservationId = crypto.randomUUID();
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
  if (res.outcome !== "reserved") throw new AiError("budget_exceeded", "AI token reservation exceeded");
  try {
    assertAccessValid(st.host, st.snap);
    if (signal.aborted || st.closed) throw new AiError("cancelled", "AI turn cancelled before dispatch");
  } catch (err) {
    await settleUsage(st, reservationId, { kind: "reported", totalTokens: 0 });
    throw err;
  }
  return dispatchTurn(st, input, reservationId, remaining, signal);
}
async function settleTurnError(
  st: SessionState,
  reservationId: string,
  err: unknown,
  signal: AbortSignal,
): Promise<never> {
  st.stopped = true;
  const usage = normalizeUsage(err instanceof AiError ? err.usage : undefined);
  await settleUsage(st, reservationId, usage);
  const code = err instanceof AiError ? err.code : undefined;
  if (code === "cancelled" || signal.aborted) throw new AiError("cancelled", "AI provider turn cancelled", usage);
  if (code === "unsupported_budget" && usage.kind === "reported" && usage.totalTokens === 0)
    throw new AiError(code, "AI provider cannot guarantee this token budget", usage);
  throw new AiError("provider_error", "AI provider turn failed", usage);
}
const normalizeUsage = (usage?: AiUsage): AiUsage =>
  usage?.kind === "reported" && Number.isSafeInteger(usage.totalTokens) && usage.totalTokens >= 0
    ? usage
    : { kind: "unknown" };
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
    return await settleTurnError(st, reservationId, err, signal);
  }
  st.turnsUsed += 1;
  const usage = normalizeUsage(result.usage);
  await settleUsage(st, reservationId, usage);
  if (usage.kind === "unknown") throw new AiError("usage_unknown", "AI provider did not report token usage", usage);
  if (usage.totalTokens > maxTotalTokens) st.stopped = true;
  assertAccessValid(st.host, st.snap);
  if (signal.aborted) throw new AiError("cancelled", "AI turn cancelled", result.usage);
  return { output: result.output, usage };
}
type RunHandlers = Parameters<NonNullable<AiSession["run"]>>[1];
function checkTool(
  tools: ReadonlySet<string>,
  { callId, name }: { callId: unknown; name: unknown },
  seen: Set<string>,
) {
  if (typeof callId !== "string" || !callId.trim() || seen.has(callId) || typeof name !== "string" || !tools.has(name))
    throw new AiError("provider_error", "Invalid or repeated AI tool call");
}
async function stepSessionTurn(
  st: SessionState,
  next: AiTurnInput,
  handlers: RunHandlers,
  sig: AbortSignal,
  seen: Set<string>,
): Promise<AiTurnInput | undefined> {
  const { output } = await executeTurn(st, next, sig);
  if (output.kind === "toolCall") {
    checkTool(st.tools, output, seen);
    seen.add(output.callId);
    const value = await handlers.onToolCall(output.callId, output.name, output.input, sig);
    return { kind: "toolResult", callId: output.callId, value };
  }
  if (typeof output.text !== "string") throw new AiError("provider_error", "Invalid AI turn output");
  const reply = await handlers.onText(output.text, sig);
  return reply !== undefined ? { kind: "text", text: reply } : undefined;
}
const isBudgetStopErr = (err: unknown): err is AiError =>
  err instanceof AiError && err.code === "budget_exceeded" && err.usage === undefined;
function notifyBudgetStop(st: SessionState, next: AiTurnInput | undefined, handlers: RunHandlers): void {
  if (next) handlers.onStop?.(st.stopped ? "AI provider exceeded reserved token budget" : "Agent turn budget reached");
}
export async function runSessionTurns(
  st: SessionState,
  initialText: string,
  handlers: RunHandlers,
  callSignal: AbortSignal,
): Promise<void> {
  const sig = AbortSignal.any([st.signal, callSignal]);
  let next: AiTurnInput | undefined = { kind: "text", text: initialText };
  const seen = new Set<string>();
  try {
    for (let i = 0; i < st.budget.maxTurns && next; i++) {
      sig.throwIfAborted();
      next = await stepSessionTurn(st, next, handlers, sig, seen);
      if (st.stopped) break;
    }
    notifyBudgetStop(st, next, handlers);
  } catch (err) {
    if (!isBudgetStopErr(err)) throw err;
    handlers.onStop?.(err.message);
  }
}
