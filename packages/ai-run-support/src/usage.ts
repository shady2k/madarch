import type * as A from "@madarch/contract-ai";
type SampleValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly SampleValue[]
  | { readonly [key: string]: SampleValue };
type SampleRecord = Readonly<Record<string, SampleValue>>;
const nonNeg = (v: SampleValue): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const optN = (v: SampleValue) => v === undefined || nonNeg(v);
const isMode = (v: SampleValue): v is A.AiUsageMode => v === "delta" || v === "cumulative";
const hasNums = (r: SampleRecord) =>
  nonNeg(r.sequence) && r.sequence >= 1 && nonNeg(r.totalTokens) && optN(r.inputTokens) && optN(r.outputTokens);
const isSample = (s: unknown): s is A.AiUsageSample => {
  if (typeof s !== "object" || s === null) return false;
  const r = s as SampleRecord;
  return (
    r.scope === "run" && typeof r.source === "string" && r.source.trim().length > 0 && isMode(r.mode) && hasNums(r)
  );
};
const keyOf = (s: A.AiUsageSample) =>
  `${s.source}:${String(s.sequence)}:${s.mode}:${String(s.totalTokens)}:${String(s.inputTokens ?? "")}:${String(s.outputTokens ?? "")}`;
const addB = (c: number, v: number | undefined, m: A.AiUsageMode) =>
  v === undefined ? c : m === "delta" ? c + v : Math.max(c, v);
const computeDelta = (s: A.AiUsageSample, lastCum: number | undefined): [number, number | undefined] | undefined =>
  s.mode === "delta"
    ? [s.totalTokens, lastCum]
    : lastCum !== undefined && s.totalTokens < lastCum
      ? undefined
      : [s.totalTokens - (lastCum ?? 0), s.totalTokens];
type State = {
  src: string;
  mode?: A.AiUsageMode | undefined;
  seq: number;
  cum?: number | undefined;
  total: number;
  input: number;
  output: number;
  invalid: number;
  hasIn: boolean;
  hasOut: boolean;
  valid: boolean;
  bad: boolean;
  accepted: A.AiUsageSample[];
  seen: Set<string>;
};
const canStep = (st: State, r: A.AiUsageSample) =>
  (!st.src || st.src === r.source) && (!st.mode || st.mode === r.mode) && r.sequence > st.seq;
const commitSample = (st: State, raw: A.AiUsageSample, step: [number, number | undefined], k: string) => {
  [st.src, st.mode, st.seq, st.valid] = [raw.source, raw.mode, raw.sequence, true];
  [st.total, st.cum] = [st.total + step[0], step[1]];
  [st.input, st.output] = [addB(st.input, raw.inputTokens, raw.mode), addB(st.output, raw.outputTokens, raw.mode)];
  [st.hasIn, st.hasOut] = [st.hasIn || raw.inputTokens !== undefined, st.hasOut || raw.outputTokens !== undefined];
  st.seen.add(k);
  st.accepted.push(Object.freeze({ ...raw }));
  return true;
};
const applySample = (st: State, raw: SampleValue | A.AiUsageSample, echo: boolean): boolean => {
  if (!isSample(raw)) {
    st.bad = true;
    st.invalid += 1;
    return false;
  }
  const k = keyOf(raw);
  if (echo && st.seen.has(k)) return true;
  const step = canStep(st, raw) ? computeDelta(raw, st.cum) : undefined;
  if (!step) {
    st.bad = true;
    st.invalid += 1;
    return false;
  }
  return commitSample(st, raw, step, k);
};
const ioOf = (st: State) => ({
  ...(st.hasIn ? { inputTokens: st.input } : {}),
  ...(st.hasOut ? { outputTokens: st.output } : {}),
});
const buildSnap = (st: State, softBudget: number | undefined, part: boolean): A.AiUsage => {
  const inv = st.invalid ? { invalidUpdates: st.invalid } : {};
  if (!st.valid) return Object.freeze({ status: "unknown", totalTokens: null, ...inv });
  const over = softBudget !== undefined && st.total > softBudget ? { overshoot: st.total - softBudget } : {};
  const status: A.AiUsageStatus = st.bad || part ? "partial" : "complete";
  return Object.freeze({
    status,
    totalTokens: st.total,
    ...ioOf(st),
    samples: Object.freeze([...st.accepted]),
    ...inv,
    ...over,
  });
};
export function createUsageTracker(softBudget?: number) {
  const st: State = {
    src: "",
    seq: 0,
    total: 0,
    input: 0,
    output: 0,
    invalid: 0,
    hasIn: false,
    hasOut: false,
    valid: false,
    bad: false,
    accepted: [],
    seen: new Set(),
  };
  return {
    record: (raw: SampleValue | A.AiUsageSample, echo = false) => applySample(st, raw, echo),
    markGap: () => {
      st.bad = true;
    },
    exceeded: () => softBudget !== undefined && st.valid && st.total >= softBudget,
    snapshot: (part = false) => buildSnap(st, softBudget, part),
  };
}
