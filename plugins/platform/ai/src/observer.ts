import type * as A from "@madarch/contract-ai";
const SK =
  /password|passwd|passphrase|secret|authorization|api.?key|cookie|credential|private.?key|access.?token|auth.?token|refresh.?token|session.?token|bearer|capability|grant/i;
const SV = /(?:Bearer\s+[A-Za-z0-9._~+/=-]{8,}|sk-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{16,})/gi;
const toJsonStr = (v: object) => {
  const tj = (v as { toJSON?: unknown }).toJSON;
  const o = typeof tj === "function" ? (tj as () => unknown).call(v) : undefined;
  return typeof o === "string" ? o : undefined;
};
export function redactValue(v: unknown, seen = new WeakSet()): unknown {
  if (typeof v === "string") return v.replace(SV, "[REDACTED]");
  if (!v || typeof v !== "object") return v;
  if (seen.has(v)) return "[Circular]";
  const j = toJsonStr(v);
  if (j !== undefined) return j;
  seen.add(v);
  if (Array.isArray(v)) return v.map((i) => redactValue(i, seen));
  return Object.fromEntries(
    Object.entries(v as Record<string, unknown>).map(([k, i]) => [k, SK.test(k) ? "[REDACTED]" : redactValue(i, seen)]),
  );
}
const TERM = new Set<A.AiEventKind>(["completed", "failed", "cancelled"]);
const callT = (fn: () => void | Promise<void>, ms: number) =>
  new Promise<boolean>((res) => {
    const t = setTimeout(() => {
      res(false);
    }, ms).unref();
    const done = (ok: boolean) => {
      clearTimeout(t);
      res(ok);
    };
    try {
      Promise.resolve(fn()).then(
        () => {
          done(true);
        },
        () => {
          done(false);
        },
      );
    } catch {
      done(false);
    }
  });
export type ObsCfg = { maxQueue?: number; timeoutMs?: number };
type DState = { seq: number; q: number; failed: boolean; ended: boolean; tail: Promise<void> };
const sendTerm = async (
  st: DState,
  runId: string,
  obs: A.AiRunObserver,
  ms: number,
  out: A.AiRunOutcome,
  reason?: string,
) => {
  if (st.ended) return st.seq;
  st.ended = true;
  await callT(() => st.tail, ms);
  const r = reason !== undefined ? { reason: redactValue(reason) as string } : {};
  const ev = Object.freeze({
    runId,
    sequence: ++st.seq,
    kind: out,
    outcome: out,
    timestamp: new Date().toISOString(),
    ...r,
  });
  await callT(() => obs.onEvent(ev), ms);
  return ev.sequence;
};
const pushEv = (st: DState, ev: A.AiRunEvent, obs: A.AiRunObserver, ms: number, fail: () => void) => {
  st.q += 1;
  st.tail = st.tail
    .then(async () => {
      if (!(await callT(() => obs.onEvent(ev), ms))) fail();
    })
    .finally(() => {
      st.q -= 1;
    });
};
export function createDispatcher(
  runId: string,
  obs: A.AiRunObserver,
  thoughts: boolean,
  onFail: () => void,
  cfg?: ObsCfg,
) {
  const [maxQ, ms] = [cfg?.maxQueue ?? 64, cfg?.timeoutMs ?? 2_000];
  const st: DState = { seq: 0, q: 0, failed: false, ended: false, tail: Promise.resolve() };
  const fail = () => {
    if (!st.failed) {
      st.failed = true;
      onFail();
    }
  };
  const emit = (d: Omit<A.AiRunEvent, "runId" | "sequence" | "timestamp">): void => {
    if (st.ended || TERM.has(d.kind) || (d.kind === "thought" && !thoughts)) return;
    if (st.q >= maxQ) {
      fail();
      return;
    }
    pushEv(
      st,
      Object.freeze({
        ...(redactValue(d) as typeof d),
        runId,
        sequence: ++st.seq,
        timestamp: new Date().toISOString(),
      }),
      obs,
      ms,
      fail,
    );
  };
  return {
    failed: () => st.failed,
    emit,
    emitTerminal: (o: A.AiRunOutcome, r?: string) => sendTerm(st, runId, obs, ms, o, r),
  };
}
