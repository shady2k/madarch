import { AiError } from "@madarch/contract-ai";
import type * as A from "@madarch/contract-ai";
import { RequestError } from "@agentclientprotocol/sdk/unstable";
import { executeAcpPrompt, type RunCtx } from "./client.ts";
import { reapChild, type AcpProcessSpawner, type AcpProfile } from "./process.ts";
const sleep = (ms: number) =>
  new Promise<void>((r) => {
    setTimeout(r, ms).unref();
  });
const bound = (p: Promise<unknown>, ms: number) => Promise.race([p.catch(() => undefined), sleep(ms)]);
const norm = (e: unknown): AiError["code"] =>
  e instanceof AiError ? e.code : e instanceof RequestError ? "protocol_error" : "transport_error";
const toUsage = (samples: readonly A.AiUsageSample[], partial: boolean): A.AiUsage => {
  if (!samples.length) return Object.freeze({ status: "unknown", totalTokens: null });
  let [total, bad, last] = [0, partial, undefined as number | undefined];
  for (const s of samples) {
    if (s.mode === "delta") total += s.totalTokens;
    else if (last !== undefined && s.totalTokens < last) bad = true;
    else [total, last] = [total + s.totalTokens - (last ?? 0), s.totalTokens];
  }
  return Object.freeze({
    status: bad ? "partial" : "complete",
    totalTokens: total,
    samples: Object.freeze([...samples]),
  });
};
const doRevoke = async (s: RunCtx, ac: AbortController, r?: string) => {
  if (s.cancelled) return;
  [s.cancelled, s.cancelReason] = [true, s.cancelReason ?? r ?? "cancelled"];
  s.input.mcpGrant?.revoke(s.cancelReason);
  ac.abort(new AiError("cancelled", s.cancelReason));
  if (s.mcpClose) await bound(s.mcpClose(), 200);
  if (s.sendCancel) await bound(s.sendCancel(), 200);
};
const settle = (s: RunCtx, err: unknown, sig: AbortSignal): [A.AiRunOutcome, string | undefined, boolean] => {
  if (s.updateErr !== undefined) return ["failed", norm(s.updateErr), true];
  if (err === undefined)
    return s.cancelled ? ["cancelled", s.cancelReason ?? "cancelled", false] : ["completed", undefined, false];
  return s.cancelled || sig.aborted ? ["cancelled", s.cancelReason ?? "cancelled", true] : ["failed", norm(err), true];
};
type St = {
  started: boolean;
  closed: boolean;
  seq: number;
  ac: AbortController;
  clean: () => Promise<boolean>;
  closeP?: Promise<boolean>;
  sp?: AcpProcessSpawner | undefined;
};
const cleanOf = (s: RunCtx, p: AcpProfile, st: St) => () =>
  (st.closeP ??=
    ((st.closed = true),
    s.input.mcpGrant?.revoke("closed"),
    (async () => {
      if (s.mcpClose) await bound(s.mcpClose(), 200);
      const ok = s.child ? await reapChild(s.child, p.graceMs, p.termMs, p.killMs) : true;
      await bound(s.chain, 200);
      s.connClose?.();
      return ok;
    })()));
const fin = async (s: RunCtx, st: St, err: unknown, sig: AbortSignal): Promise<A.AiRunResult> => {
  const [ok, [out, rsn, part]] = [await st.clean(), settle(s, err, sig)];
  const [outcome, reason]: [A.AiRunOutcome, string | undefined] = ok ? [out, rsn] : ["failed", "cleanup_failed"];
  const usage = toUsage(s.samples, !ok || part);
  return Object.freeze({ runId: s.input.runId, outcome, ...(reason ? { reason } : {}), usage, finalSequence: st.seq });
};
const runOne = async (s: RunCtx, st: St, obs: A.AiRunObserver, cSig: AbortSignal) => {
  if (st.closed || st.started)
    throw new AiError(st.closed ? "session_closed" : "session_busy", "ACP session unavailable");
  [st.started, s.obs] = [true, obs];
  const sig = AbortSignal.any([cSig, st.ac.signal]);
  sig.addEventListener(
    "abort",
    () => {
      void doRevoke(s, st.ac, "aborted");
    },
    { once: true },
  );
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
    updateErr: undefined,
    cancelled: false,
  };
  st.clean = cleanOf(s, profile, st);
  const close = async () => {
    await doRevoke(s, st.ac, "closed");
    if (!(await st.clean())) throw new AiError("cleanup_failed", "ACP child did not exit");
  };
  return {
    cancel: (r?: string) => doRevoke(s, st.ac, r),
    close,
    run: (obs: A.AiRunObserver, cSig: AbortSignal) => runOne(s, st, obs, cSig),
  };
}
