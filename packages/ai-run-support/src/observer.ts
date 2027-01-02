import type * as A from "@madarch/contract-ai";
export type RedactableValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly RedactableValue[]
  | { readonly [key: string]: RedactableValue };
type RedactableRecord = Readonly<Record<string, RedactableValue>>;
type JsonSerializable = { toJSON?: () => RedactableValue };
const SK_BASE =
  "password|passwd|passphrase|secret|authorization|proxy-authorization|api[_-]?key|cookie|credential|private[_-]?key|(?:access|auth|refresh|session|mcp|id|api|bearer|csrf|secret)[_-]?token|bearer|capability|grant";
const SK = new RegExp(`(?:${SK_BASE}|^token$|[_.-]token$)`, "i");
const SV_TOK =
  /(?:Bearer\s+[A-Za-z0-9._~+/=-]{8,}|Basic\s+[A-Za-z0-9+/=]{8,}|sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{16,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})/gi;
const KV_KEY = `(?:${SK_BASE}|token)`;
const SV_AUTH = /((?:authorization|proxy-authorization)\s*[:=]\s*)(?:(?:Bearer|Basic)\s+)?[^\s,;"'}]+/gi;
const SV_KV = new RegExp(`((?:^|[\\s&;?,({])["']?${KV_KEY}["']?\\s*=\\s*)[^\\s&;,}"']+`, "gi");
const SV_JSON = new RegExp(`("${KV_KEY}"\\s*:\\s*")[^"]*(")`, "gi");
const redactString = (s: string): string =>
  s
    .replace(SV_AUTH, "$1[REDACTED]")
    .replace(SV_JSON, "$1[REDACTED]$2")
    .replace(SV_KV, "$1[REDACTED]")
    .replace(SV_TOK, "[REDACTED]");
const toJsonStr = (v: object) => {
  const tj = (v as JsonSerializable).toJSON;
  const o = typeof tj === "function" ? tj.call(v) : undefined;
  return typeof o === "string" ? redactString(o) : undefined;
};
function redactStr(v: string, seen: WeakSet<object>, depth: number): string {
  const t = v.trim();
  if (depth < 8 && (t.startsWith("{") || t.startsWith("["))) {
    try {
      const p = JSON.parse(t) as RedactableValue;
      if (p && typeof p === "object") return JSON.stringify(redactValue(p, seen, depth + 1));
    } catch {
      /* not JSON */
    }
  }
  return redactString(v);
}
function redactObj(v: object, seen: WeakSet<object>, depth: number): RedactableValue {
  if (seen.has(v)) return "[Circular]";
  const j = toJsonStr(v);
  if (j !== undefined) return j;
  seen.add(v);
  if (Array.isArray(v)) return (v as readonly RedactableValue[]).map((i) => redactValue(i, seen, depth + 1));
  const map = ([k, i]: [string, RedactableValue]) => [k, SK.test(k) ? "[REDACTED]" : redactValue(i, seen, depth + 1)];
  return Object.fromEntries(Object.entries(v as RedactableRecord).map(map)) as RedactableRecord;
}
export function redactValue(v: RedactableValue | object, seen = new WeakSet(), depth = 0): RedactableValue {
  if (typeof v === "string") return redactStr(v, seen, depth);
  return v && typeof v === "object" ? redactObj(v, seen, depth) : v;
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
type TerminalDispatch = { sequence: number; outcome: A.AiRunOutcome; reason?: string };
type DState = { seq: number; q: number; failed: boolean; ended: boolean; tail: Promise<void> };
const termOutcome = (st: DState, out: A.AiRunOutcome, r?: string): [A.AiRunOutcome, string | undefined] =>
  st.failed && r !== "cleanup_failed" ? ["failed", "observer_error"] : [out, r];
const sendTerm = async (
  st: DState,
  runId: string,
  obs: A.AiRunObserver,
  ms: number,
  out: A.AiRunOutcome,
  fail: () => void,
  reason?: string,
): Promise<TerminalDispatch> => {
  if (st.ended) {
    const [outcome, finalR] = termOutcome(st, out, reason);
    return { sequence: st.seq, outcome, ...(finalR ? { reason: finalR } : {}) };
  }
  st.ended = true;
  if (!(await callT(() => st.tail, ms))) fail();
  const [preOut, preR] = termOutcome(st, out, reason);
  const r = preR !== undefined ? { reason: redactValue(preR) as string } : {};
  const ev = Object.freeze({
    runId,
    sequence: ++st.seq,
    kind: preOut,
    outcome: preOut,
    timestamp: new Date().toISOString(),
    ...r,
  });
  if (!(await callT(() => obs.onEvent(ev), ms))) fail();
  const [outcome, finalR] = termOutcome(st, preOut, preR);
  return { sequence: ev.sequence, outcome, ...(finalR ? { reason: finalR } : {}) };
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
    const safe = Object.freeze({
      ...(redactValue(d) as RedactableRecord),
      kind: d.kind,
      runId,
      sequence: ++st.seq,
      timestamp: new Date().toISOString(),
    });
    pushEv(st, safe, obs, ms, fail);
  };
  return {
    failed: () => st.failed,
    emit,
    emitTerminal: (o: A.AiRunOutcome, r?: string) => sendTerm(st, runId, obs, ms, o, fail, r),
  };
}
