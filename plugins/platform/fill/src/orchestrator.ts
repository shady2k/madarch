import { fillReportStatus } from "@madarch/contract-fill";
import type * as F from "@madarch/contract-fill";
import type { SourceSnapshot } from "@madarch/contract-source";
import { runAgentFill, type AgentRt } from "./agent.ts";
import { applyEntity, applyRelation, makeTracker, note, type RunState, type WriteTracker } from "./executor.ts";
import * as P from "./plan.ts";
type FillRt = AgentRt & {
  producers: readonly P.AnyProducer[];
  lifecycle: AbortSignal;
  resolveSource?:
    | ((source: F.FillSource, signal: AbortSignal, consumers: readonly string[]) => Promise<SourceSnapshot>)
    | undefined;
};
type Acc = { nodes: number; edges: number; sha: string; unknown: boolean; cancelled: boolean };
const pSig = (b: AbortSignal, ms?: number) =>
  ms !== undefined && Number.isFinite(ms) && ms > 0 ? AbortSignal.any([b, AbortSignal.timeout(ms)]) : b;
const errMsg = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const resolveOut = (u: boolean, w: number, c: boolean): F.FillOutcome =>
  u ? "unknown" : w > 0 ? "committed" : c ? "rolled_back" : "committed";
const isAborted = (sig: AbortSignal): boolean => sig.aborted;
const isAbortedErr = (e: unknown, s: AbortSignal): boolean =>
  isAborted(s) ||
  (e instanceof Error &&
    (/^(?:Abort|Timeout)Error$/.test(e.name) ||
      e.message === "Aborted" ||
      ("code" in e && (e.code === "cancelled" || e.code === "access_revoked"))));
async function runLoop<T>(
  s: RunState,
  t: WriteTracker,
  items: readonly T[],
  fn: (st: RunState, tr: WriteTracker, i: T) => Promise<void>,
) {
  for (const i of items) {
    if (s.signal.aborted) return void ([t.cancelled, t.stopped] = [true, true]);
    await fn(s, t, i);
    if (t.stopped) return;
  }
}
function finishTracker(t: WriteTracker, p: P.AnyProducer, commitSha: string, error?: string): P.ExecResult {
  const written = t.nodesWritten + t.edgesWritten;
  if (t.cancelled && written > 0) note(t, "Cancelled after partial writes", "cancel:partial");
  const outcome = resolveOut(t.hasUnknown, written, t.cancelled);
  const status = P.batchStatus(outcome, t.problems.length, t.skippedKinds.size, written, t.cancelled, error);
  const report = Object.freeze<F.FillProducerReport>({
    producerId: p.id,
    mode: p.mode,
    coverage: p.coverage,
    status,
    nodes: t.nodesWritten,
    edges: t.edgesWritten,
    skippedKinds: Object.freeze([...t.skippedKinds].sort()),
    problems: Object.freeze(t.problems),
    ...(error !== undefined ? { error } : {}),
  });
  return { report, commitSha, outcome };
}
async function execBatch(s: RunState, req: string, p: P.AnyProducer, batch: F.FillBatch): Promise<P.ExecResult> {
  const [{ entities, relations }, t] = [P.splitIntents(batch.intents), makeTracker(p, req, batch.problems ?? [])];
  if (isAborted(s.signal))
    return (([t.cancelled, t.stopped] = [true, true]), finishTracker(t, p, batch.commitSha, "Cancelled"));
  try {
    await runLoop(s, t, entities, applyEntity);
    if (!t.stopped) await runLoop(s, t, relations, applyRelation);
    return finishTracker(t, p, batch.commitSha);
  } catch (err) {
    const msg = errMsg(err);
    if (isAborted(s.signal)) t.cancelled = true;
    return (note(t, msg, `err:${msg}`), finishTracker(t, p, batch.commitSha, msg));
  }
}
const failOne = (p: P.AnyProducer, req: string, msg: string, c: boolean) => {
  const t = makeTracker(p, req, c && msg === "Cancelled" ? [] : [{ producerId: p.id, message: msg }]);
  t.cancelled = c;
  return finishTracker(t, p, "", msg);
};
async function runOne(s: RunState, rt: FillRt, input: F.FillRunInput, runId: string, p: P.AnyProducer, snap?: SourceSnapshot) {
  const [req, sig] = [`${runId}:${p.id}`, pSig(s.signal, input.budget?.timeoutMs)];
  if (sig.aborted) return failOne(p, req, "Cancelled", true);
  try {
    const st = { ...s, signal: sig };
    if ("createSession" in p)
      return await runAgentFill(rt, st, p, { ...input, requestId: req }, (b, cs) => execBatch({ ...s, signal: cs }, req, p, b));
    const { scope, producers, ...detIn } = input;
    void [scope, producers];
    const ctx: F.FillProducerContext = { signal: sig, now: rt.now, ...(snap && p.mode === "deterministic" ? { snapshot: snap } : {}) };
    return await execBatch(st, req, p, await p.run({ ...detIn, requestId: req }, ctx));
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
const stepInput = (input: F.FillRunInput, p: P.AnyProducer, sha: string): F.FillRunInput =>
  p.mode === "agent" && sha ? { ...input, source: { ...input.source, commitSha: sha } } : input;
const stepState = (s: RunState, p: P.AnyProducer): RunState => (p.mode === "agent" ? { ...s, refToId: new Map() } : s);
async function executeRun(rt: FillRt, input: F.FillRunInput, runId: string, signal: AbortSignal) {
  const startedAt = rt.now();
  const { selected, skipped } = P.selectProducers(rt.producers, input.producers);
  const consumers = selected.filter((p) => p.mode === "deterministic").map((p) => p.id);
  const snapshot = await rt.resolveSource?.(input.source, signal, consumers);
  const s: RunState = { ops: rt.ops, catalog: P.discoverKinds(rt.ops), refToId: new Map(), schemas: new Map(), signal };
  const reports: F.FillProducerReport[] = [];
  const problems: F.FillProblem[] = skipped.map((id) => ({ producerId: id, message: `Producer not installed: ${id}` }));
  const acc: Acc = { nodes: 0, edges: 0, sha: snapshot?.commitSha ?? input.source.commitSha ?? "", unknown: false, cancelled: false };
  for (const p of selected) {
    const res = await runOne(stepState(s, p), rt, stepInput(input, p, acc.sha), runId, p, snapshot);
    if (recRes(acc, res, reports, problems, s.signal.aborted)) break;
  }
  const outcome = resolveOut(acc.unknown, acc.nodes + acc.edges, acc.cancelled);
  return Object.freeze({
    runId,
    status: fillReportStatus(reports, outcome),
    commitSha: acc.sha,
    outcome,
    nodesWritten: acc.nodes,
    edgesWritten: acc.edges,
    skippedKinds: Object.freeze([...new Set(reports.flatMap((r) => r.skippedKinds))].sort()),
    startedAt,
    finishedAt: rt.now(),
    producers: Object.freeze(reports),
    problems: Object.freeze(problems),
  });
}
export function createFillService(rt: FillRt): F.FillService {
  const [states, ordered, active] = [
    new Map<string, { running: number; runs: number; lastRun?: F.FillRunReport }>(),
    P.sortProducers(rt.producers),
    () => new Set(P.discoverKinds(rt.ops).writable.keys()),
  ];
  return {
    producers: () => Object.freeze(ordered.map((p) => P.describeProducer(p, active()))),
    plan: (ids) => P.buildPlan(ordered, active(), ids),
    async run(input, signal) {
      const st = states.get(input.scope.graphId) ?? { running: 0, runs: 0 };
      states.set(input.scope.graphId, st);
      st.running += 1;
      try {
        const rep = await executeRun(rt, input, input.requestId ?? `fill-${crypto.randomUUID()}`, AbortSignal.any([rt.lifecycle, signal]));
        [st.runs, st.lastRun] = [st.runs + 1, rep];
        return rep;
      } finally {
        st.running -= 1;
      }
    },
    status(gid): F.FillStatus {
      const { running = 0, runs = 0, lastRun } = states.get(gid) ?? {};
      return Object.freeze({ running: running > 0, runs, ...(lastRun ? { lastRun } : {}) });
    },
  };
}
