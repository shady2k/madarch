import { createUsageTracker } from "@madarch/ai-run-support";
import { AiError } from "@madarch/contract-ai";
import type * as A from "@madarch/contract-ai";
import { RequestError } from "@agentclientprotocol/sdk/unstable";
import { executeAcpPrompt, type RunCtx } from "./client.ts";
import { reapChild, type AcpProcessSpawner, type AcpProfile } from "./process.ts";
const noop = () => undefined;
const bound = (p: Promise<unknown>, ms: number): Promise<void> =>
  Promise.race([p.then(noop, noop), new Promise<void>((r) => void setTimeout(r, ms).unref())]);
const norm = (e: unknown): AiError["code"] =>
  e instanceof AiError ? e.code : e instanceof RequestError ? "protocol_error" : "transport_error";
const toUsage = (samples: readonly A.AiUsageSample[], partial: boolean): A.AiUsage => {
  const tr = createUsageTracker();
  for (const s of samples) tr.record(s);
  return tr.snapshot(partial);
};
type St = {
  started: boolean;
  closed: boolean;
  seq: number;
  ac: AbortController;
  cancelP?: Promise<void>;
  clean: () => Promise<boolean>;
  closeP?: Promise<boolean>;
  sp?: AcpProcessSpawner | undefined;
};
const revokeAndCancel = (s: RunCtx, st: St, r?: string): Promise<void> => {
  if (!s.cancelled) {
    [s.cancelled, s.cancelReason] = [true, s.cancelReason ?? r ?? "cancelled"];
    s.input.mcpGrant?.revoke(s.cancelReason);
    st.ac.abort(new AiError("cancelled", s.cancelReason));
  }
  return s.sendCancel ? (st.cancelP ??= bound(s.sendCancel(), 200)) : Promise.resolve();
};
const settle = (s: RunCtx, err: unknown, sig: AbortSignal): [A.AiRunOutcome, string | undefined, boolean] => {
  if (s.fatalErr !== undefined) return ["failed", norm(s.fatalErr), true];
  if (err === undefined)
    return s.cancelled ? ["cancelled", s.cancelReason ?? "cancelled", false] : ["completed", undefined, false];
  return s.cancelled || sig.aborted ? ["cancelled", s.cancelReason ?? "cancelled", true] : ["failed", norm(err), true];
};
const cleanOf = (s: RunCtx, p: AcpProfile, st: St) => () =>
  (st.closeP ??= (async () => {
    st.closed = true;
    s.input.mcpGrant?.revoke(s.cancelReason ?? "closed");
    if (s.cancelled) await revokeAndCancel(s, st, s.cancelReason);
    if (s.mcpClose) await bound(s.mcpClose(), 200);
    const ok = s.child ? await reapChild(s.child, p.graceMs, p.termMs, p.killMs) : true;
    return (await bound(s.chain, 200), s.connClose?.(), ok);
  })());
const fin = async (s: RunCtx, st: St, err: unknown, sig: AbortSignal): Promise<A.AiRunResult> => {
  const [ok, [out, rsn, part]] = [await st.clean(), settle(s, err, sig)];
  const [outcome, reason]: [A.AiRunOutcome, string | undefined] = ok ? [out, rsn] : ["failed", "cleanup_failed"];
  const r = reason ? { reason } : {};
  return Object.freeze({
    runId: s.input.runId,
    outcome,
    ...r,
    usage: {
      ...toUsage(s.samples, !ok || part),
      ...(s.contextWindow ? { contextWindow: s.contextWindow } : {}),
    },
    finalSequence: st.seq,
  });
};
const runOne = async (s: RunCtx, st: St, obs: A.AiRunObserver, cSig: AbortSignal) => {
  if (st.closed || st.started)
    throw new AiError(st.closed ? "session_closed" : "session_busy", "ACP session unavailable");
  [st.started, s.obs] = [true, obs];
  const sig = AbortSignal.any([cSig, st.ac.signal]);
  sig.addEventListener("abort", () => void (s.fatalErr === undefined && revokeAndCancel(s, st, "aborted")), {
    once: true,
  });
  let err: unknown;
  try {
    sig.throwIfAborted();
    if ((await executeAcpPrompt(s, st.ac, sig, st.sp)) === "cancelled")
      [s.cancelled, s.cancelReason] = [true, s.cancelReason ?? "cancelled"];
  } catch (e) {
    err = e;
  } finally {
    s.input.mcpGrant?.revoke("terminal");
  }
  return fin(s, st, err, sig);
};
export function createAcpSession(profile: AcpProfile, input: A.AiProviderOpenInput, sp?: AcpProcessSpawner) {
  const st: St = {
    started: false,
    closed: false,
    seq: 0,
    ac: new AbortController(),
    clean: () => Promise.resolve(true),
    sp,
  };
  const s: RunCtx = {
    profile,
    input,
    samples: [],
    obs: { onEvent: () => undefined },
    seq: () => ++st.seq,
    chain: Promise.resolve(),
    fatalErr: undefined,
    cancelled: false,
  };
  st.clean = cleanOf(s, profile, st);
  return {
    cancel: (r?: string) => revokeAndCancel(s, st, r),
    notify: (message: string) =>
      st.closed || s.cancelled || !s.sendNotify ? Promise.resolve() : s.sendNotify(message),
    close: async () => {
      await revokeAndCancel(s, st, "closed");
      if (!(await st.clean())) throw new AiError("cleanup_failed", "ACP child did not exit");
    },
    run: (obs: A.AiRunObserver, cSig: AbortSignal) => runOne(s, st, obs, cSig),
  };
}
