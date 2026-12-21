import { AiError } from "@madarch/contract-ai";
import { fillReportStatus } from "@madarch/contract-fill";
import type * as F from "@madarch/contract-fill";
import type { RunPrincipal } from "@madarch/contract-operations";
import type { SourceSnapshot } from "@madarch/contract-source";
import { runAgentFill, type AgentRt } from "./agent.ts";
import { applyEntity, applyRelation, makeTracker, note, type RunState, type WriteTracker } from "./executor.ts";
import * as P from "./plan.ts";
type ResolveSrc = (source: F.FillSource, signal: AbortSignal, consumers: readonly string[]) => Promise<SourceSnapshot>;
type FillRt = AgentRt & {
  ops: RunState["ops"];
  producers: readonly P.AnyProducer[];
  lifecycle: AbortSignal;
  resolveSource?: ResolveSrc | undefined;
};
type Acc = { nodes: number; edges: number; sha: string; unknown: boolean; cancelled: boolean };
const pSig = (b: AbortSignal, ms?: number) =>
  ms !== undefined && Number.isSafeInteger(ms) && ms > 0 ? AbortSignal.any([b, AbortSignal.timeout(ms)]) : b;
const errMsg = (err: unknown) =>
  err instanceof AiError
    ? err.code === "forbidden"
      ? "AI or required graph read permission unavailable (ai.use / graph.read)"
      : `AI request failed (${err.code})`
    : "Fill producer or write failed";
const resolveOut = (u: boolean, w: number, c: boolean): F.FillOutcome =>
  u ? "unknown" : w > 0 ? "committed" : c ? "rolled_back" : "committed";
const isAbortedErr = (e: unknown, s: AbortSignal): boolean =>
  s.aborted || (e instanceof AiError && (e.code === "cancelled" || e.code === "access_revoked"));
const aborted = (s: AbortSignal) => s.aborted;
type StepFn<T> = (st: RunState, tr: WriteTracker, i: T) => Promise<void>;
async function runLoop<T>(s: RunState, t: WriteTracker, items: readonly T[], fn: StepFn<T>) {
  for (const i of items) {
    if (aborted(s.signal)) return void ([t.cancelled, t.stopped] = [true, true]);
    await fn(s, t, i);
    if (aborted(s.signal)) return void ([t.cancelled, t.stopped] = [true, true]);
    if (t.stopped) return;
  }
}
function finishTracker(t: WriteTracker, p: P.AnyProducer, commitSha: string, error?: string): P.ExecResult {
  const written = t.nodesWritten + t.edgesWritten;
  if (t.cancelled && written > 0) note(t, "Cancelled after partial writes");
  const outcome = resolveOut(t.hasUnknown, written, t.cancelled);
  const status = P.batchStatus(outcome, t.problems.length, t.skippedKinds.size, written, t.cancelled, error);
  const skippedKinds = Object.freeze([...t.skippedKinds].sort());
  const { id: producerId, mode, coverage } = p;
  const head = { producerId, mode, coverage, status, nodes: t.nodesWritten, edges: t.edgesWritten };
  const tail = { skippedKinds, problems: Object.freeze(t.problems) };
  const report = Object.freeze(error === undefined ? { ...head, ...tail } : { ...head, ...tail, error });
  return { report, commitSha, outcome };
}
async function execBatch(s: RunState, req: string, p: P.AnyProducer, batch: F.FillBatch): Promise<P.ExecResult> {
  const [{ entities, relations }, t] = [P.splitIntents(batch.intents), makeTracker(p, req, batch.problems ?? [])];
  try {
    await runLoop(s, t, entities, applyEntity);
    if (!t.stopped) await runLoop(s, t, relations, applyRelation);
    return finishTracker(t, p, batch.commitSha);
  } catch (err) {
    const msg = errMsg(err);
    if (s.signal.aborted) t.cancelled = true;
    return (note(t, msg, `err:${msg}`), finishTracker(t, p, batch.commitSha, msg));
  }
}
const failOne = (p: P.AnyProducer, req: string, msg: string, c: boolean) => {
  const t = makeTracker(p, req, c && msg === "Cancelled" ? [] : [{ producerId: p.id, message: msg }]);
  t.cancelled = c;
  return finishTracker(t, p, "", msg);
};
async function runOne(
  s: RunState,
  rt: FillRt,
  input: F.FillRunInput,
  runId: string,
  p: P.AnyProducer,
  snap?: SourceSnapshot,
) {
  const [req, sig] = [`${runId}:${p.id}`, pSig(s.signal, input.budget?.timeoutMs)];
  if (sig.aborted) return failOne(p, req, "Cancelled", true);
  try {
    const st = { ...s, signal: sig };
    if ("createSession" in p)
      return await runAgentFill(rt, st, p, { ...input, requestId: req }, (b, cs) =>
        execBatch({ ...s, signal: cs }, req, p, b),
      );
    const { scope, producers, ...detIn } = input;
    void [scope, producers];
    const ctx = { signal: sig, now: rt.now };
    const producerCtx = snap && p.mode === "deterministic" ? { ...ctx, snapshot: snap } : ctx;
    return await execBatch(st, req, p, await p.run({ ...detIn, requestId: req }, producerCtx));
  } catch (err) {
    return failOne(p, req, errMsg(err), isAbortedErr(err, sig));
  }
}
function recRes(acc: Acc, r: P.ExecResult, rs: F.FillProducerReport[], ps: F.FillProblem[], aborted: boolean) {
  rs.push(r.report);
  ps.push(...r.report.problems);
  acc.sha ||= r.commitSha;
  acc.nodes += r.report.nodes;
  acc.edges += r.report.edges;
  acc.unknown ||= r.outcome === "unknown";
  acc.cancelled ||= r.outcome === "rolled_back" || aborted;
  return acc.unknown || acc.cancelled;
}
const stepIn = (i: F.FillRunInput, p: P.AnyProducer, sha: string) =>
  p.mode === "agent" && sha ? { ...i, source: { ...i.source, commitSha: sha } } : i;

async function executeRun(
  rt: FillRt,
  input: F.FillRunInput,
  runId: string,
  signal: AbortSignal,
  runPrincipal?: RunPrincipal,
) {
  const [startedAt, { selected, skipped }] = [rt.now(), P.selectProducers(rt.producers, input.producers)];
  const consumers = selected.filter((p) => p.mode === "deterministic").map((p) => p.id);
  const snapshot = await rt.resolveSource?.(input.source, signal, consumers);
  const s: RunState = {
    ops: rt.ops,
    catalog: P.discoverKinds(rt.ops),
    refToId: new Map(),
    schemas: new Map(),
    signal,
    runPrincipal,
  };
  const reports: F.FillProducerReport[] = [];
  const problems: F.FillProblem[] = skipped.map((id) => ({ producerId: id, message: `Producer not installed: ${id}` }));
  const sha = snapshot?.commitSha ?? input.source.commitSha ?? "";
  const acc: Acc = { nodes: 0, edges: 0, sha, unknown: false, cancelled: false };
  for (const p of selected) {
    const state = p.mode === "agent" ? { ...s, refToId: new Map<string, string>() } : s;
    const res = await runOne(state, rt, stepIn(input, p, acc.sha), runId, p, snapshot);
    if (recRes(acc, res, reports, problems, s.signal.aborted)) break;
  }
  const outcome = resolveOut(acc.unknown, acc.nodes + acc.edges, acc.cancelled);
  const meta = { runId, status: fillReportStatus(reports, outcome), commitSha: acc.sha, outcome };
  const counts = { nodesWritten: acc.nodes, edgesWritten: acc.edges, startedAt, finishedAt: rt.now() };
  const skippedKinds = Object.freeze([...new Set(reports.flatMap((r) => r.skippedKinds))].sort());
  Object.freeze(reports);
  Object.freeze(problems);
  return Object.freeze({ ...meta, ...counts, skippedKinds, producers: reports, problems });
}
type FillServiceExt = F.FillService & {
  runWithPrincipal(input: F.FillRunInput, signal: AbortSignal, runPrincipal?: RunPrincipal): Promise<F.FillRunReport>;
};
export function createFillService(rt: FillRt): FillServiceExt {
  const states = new Map<string, { running: number; runs: number; lastRun?: F.FillRunReport }>();
  const ordered = P.sortProducers(rt.producers);
  const active = () => new Set(P.discoverKinds(rt.ops).writable.keys());
  async function runP(input: F.FillRunInput, signal: AbortSignal, rp?: RunPrincipal) {
    const st = states.get(input.scope.graphId) ?? { running: 0, runs: 0 };
    states.set(input.scope.graphId, st);
    st.running += 1;
    try {
      const id = rp?.runId ?? input.requestId ?? `fill-${crypto.randomUUID()}`;
      const rep = await executeRun(rt, input, id, AbortSignal.any([rt.lifecycle, signal]), rp);
      [st.runs, st.lastRun] = [st.runs + 1, rep];
      return rep;
    } finally {
      st.running -= 1;
    }
  }
  return {
    producers: () => Object.freeze(ordered.map((p) => P.describeProducer(p, active()))),
    plan: (ids) => P.buildPlan(ordered, active(), ids),
    run: (input, signal) => runP(input, signal),
    runWithPrincipal: (input, signal, rp) => runP(input, signal, rp),
    status: (gid) => {
      const st = states.get(gid);
      return Object.freeze({ ...st, running: Boolean(st?.running), runs: st?.runs ?? 0 });
    },
  };
}
