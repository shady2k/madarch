import { createDispatcher, createUsageTracker, mergeOut, settle, type ObsCfg } from "@madarch/ai-run-support";
import { AiError } from "@madarch/contract-ai";
import type * as A from "@madarch/contract-ai";
import { assertAccessValid, type AccessSnapshot, type AiHost } from "./access.ts";
export type { ObsCfg };
export type SessionRuntime = {
  host: AiHost;
  store: A.AiStore | undefined;
  providers: ReadonlyMap<string, A.AiProvider>;
  lifecycle: AbortSignal;
  observer?: ObsCfg | undefined;
};
export const checkReady = (h: AiHost, s: AccessSnapshot, sig: AbortSignal) => {
  assertAccessValid(h, s);
  if (sig.aborted) throw new AiError("cancelled", "AI session cancelled");
};
export const closeP = (p: A.AiProviderSession) =>
  p.close().catch(() => {
    throw new AiError("provider_error", "AI provider close failed");
  });
const syncUsage = (tr: ReturnType<typeof createUsageTracker>, u?: A.AiUsage) => {
  if (u?.samples?.length) for (const s of u.samples) tr.record(s, true);
  else tr.markGap();
};
type Active = {
  rt: SessionRuntime;
  cid: string;
  i: A.AiOpenInput;
  snap: AccessSnapshot;
  store: A.AiStore;
  budget: A.AiBudget;
  provider: A.AiProviderSession;
  grant: A.AiToolGateway;
  sig: AbortSignal;
  ac: AbortController;
  stop: () => void;
  stopReason?: string;
};
const abortRun = (a: Active, code: "observer_error" | "cancelled", msg: string) => {
  a.stopReason ??= msg;
  a.grant.revoke(msg);
  a.ac.abort(new AiError(code, msg));
  void a.provider.cancel(msg).catch(() => undefined);
};
const reserve = async (a: Active, resId: string, rSig: AbortSignal) => {
  const req = {
    workspaceId: a.snap.workspaceId,
    consumerId: a.cid,
    requestId: a.i.sessionId ?? a.i.runId,
    reservationId: resId,
    tokens: a.budget.maxTokens,
    limitTokens: a.budget.maxTokens,
  };
  if ((await a.store.reserve(req, rSig)).outcome !== "reserved")
    throw new AiError("budget_exceeded", "AI token budget exceeded");
};
const wrapObs = (
  a: Active,
  tr: ReturnType<typeof createUsageTracker>,
  disp: ReturnType<typeof createDispatcher>,
): A.AiRunObserver => ({
  onEvent(ev) {
    if (ev.kind === "usage" || ev.usage) {
      tr.record(ev.usage);
      if (tr.exceeded()) abortRun(a, "cancelled", "token_budget_exceeded");
    }
    if (ev.kind !== "completed" && ev.kind !== "failed" && ev.kind !== "cancelled") disp.emit(ev);
  },
});
const outOf = async (
  id: string,
  outcome: A.AiRunOutcome,
  usage: A.AiUsage,
  d: ReturnType<typeof createDispatcher>,
  r?: string,
) => {
  const td = await d.emitTerminal(outcome, r);
  return Object.freeze({
    runId: id,
    outcome: td.outcome,
    ...(td.reason ? { reason: td.reason } : {}),
    usage,
    finalSequence: td.sequence,
  });
};
async function executeRun(a: Active, obs: A.AiRunObserver, cSig: AbortSignal): Promise<A.AiRunResult> {
  const [rSig, disp] = [
    AbortSignal.any([a.sig, cSig]),
    createDispatcher(
      a.i.runId,
      obs,
      Boolean(a.i.recordThoughts),
      () => {
        abortRun(a, "observer_error", "observer_error");
      },
      a.rt.observer,
    ),
  ];
  assertAccessValid(a.rt.host, a.snap);
  if (rSig.aborted) {
    a.grant.revoke("cancelled");
    a.stop();
    return outOf(a.i.runId, "cancelled", Object.freeze({ status: "unknown", totalTokens: null }), disp, "cancelled");
  }
  const [resId, tr] = [crypto.randomUUID(), createUsageTracker(a.budget.maxTokens)];
  await reserve(a, resId, rSig);
  let [raw, err]: [A.AiRunResult | undefined, AiError | undefined] = [undefined, undefined];
  try {
    assertAccessValid(a.rt.host, a.snap);
    rSig.throwIfAborted();
    raw = await a.provider.run(wrapObs(a, tr, disp), rSig);
    syncUsage(tr, raw.usage);
  } catch (e) {
    err = e instanceof AiError ? e : undefined;
    syncUsage(tr, err?.usage);
  } finally {
    a.grant.revoke("terminal");
    a.stop();
  }
  return finalizeRun(a, resId, raw, err, tr, disp, rSig);
}
async function finalizeRun(
  a: Active,
  resId: string,
  raw: A.AiRunResult | undefined,
  err: AiError | undefined,
  tr: ReturnType<typeof createUsageTracker>,
  disp: ReturnType<typeof createDispatcher>,
  rSig: AbortSignal,
) {
  const rawUsage = tr.snapshot(raw?.usage.status === "partial");
  const contextWindow = raw?.usage.contextWindow;
  const usage: A.AiUsage = contextWindow ? Object.freeze({ ...rawUsage, contextWindow }) : rawUsage;
  const m = mergeOut(raw, err, disp.failed(), rSig, a.stopReason);
  const ok = await settle(a.store, a.snap.workspaceId, resId, usage);
  const [outcome, reason]: [A.AiRunOutcome, string | undefined] = ok
    ? [m.out, m.reason]
    : ["failed", m.reason === "cleanup_failed" ? "cleanup_failed" : "settlement_failed"];
  return outOf(a.i.runId, outcome, usage, disp, reason);
}
export function wrapSession(a: Active): A.AiSession {
  let [started, closed] = [false, false];
  return {
    runId: a.i.runId,
    signal: a.sig,
    run: (obs, cSig) => {
      if (closed || started)
        return Promise.reject(new AiError(closed ? "session_closed" : "session_busy", "AI session unavailable"));
      started = true;
      return executeRun(a, obs, cSig);
    },
    ...(a.provider.notify
      ? {
          notify: (message: string) =>
            closed || a.sig.aborted ? Promise.resolve() : (a.provider.notify?.(message) ?? Promise.resolve()),
        }
      : {}),
    cancel: async (r) => {
      a.grant.revoke(r);
      a.ac.abort(new AiError("cancelled", r ?? "Cancelled"));
      await a.provider.cancel(r).catch(() => undefined);
    },
    close: async () => {
      if (closed) return;
      closed = true;
      a.grant.revoke("closed");
      a.stop();
      a.ac.abort(new AiError("cancelled", "AI session closed"));
      await closeP(a.provider);
    },
  };
}
