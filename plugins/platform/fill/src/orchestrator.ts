import type { Ai } from "@madarch/contract-ai";
import type * as F from "@madarch/contract-fill";
import type { Operations } from "@madarch/contract-operations";
import { runAgentFill } from "./agent.ts";
import { applyEntity, applyRelation, makeTracker, note, type RunState, type WriteTracker } from "./executor.ts";
import * as P from "./plan.ts";
type FillRt = {
  ops: Operations;
  ai?: Ai;
  producers: readonly P.AnyProducer[];
  lifecycle: AbortSignal;
  now: () => string;
  resolveContentLanguage?: (workspaceId: string) => string | undefined;
};
type GState = { running: number; runs: number; lastRun?: F.FillRunReport };
const pSig = (b: AbortSignal, ms?: number) =>
  ms !== undefined && Number.isFinite(ms) && ms > 0 ? AbortSignal.any([b, AbortSignal.timeout(ms)]) : b;
const errMsg = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const resolveOut = (unknown: boolean, written: number, cancelled: boolean): F.FillOutcome =>
  unknown ? "unknown" : written > 0 ? "committed" : cancelled ? "rolled_back" : "committed";
const errStatus = (written: number, cancelled: boolean): F.FillProducerReport["status"] =>
  written > 0 ? "partial" : cancelled ? "cancelled" : "failed";
async function runLoop<T>(
  s: RunState,
  t: WriteTracker,
  items: readonly T[],
  fn: (st: RunState, tr: WriteTracker, i: T) => Promise<void>,
) {
  for (const i of items) {
    if (s.signal.aborted) {
      [t.cancelled, t.stopped] = [true, true];
      return;
    }
    await fn(s, t, i);
    if (t.stopped) return;
  }
}
function finishTracker(t: WriteTracker, p: P.AnyProducer, commitSha: string, error?: string): P.ExecResult {
  const written = t.nodesWritten + t.edgesWritten;
  if (t.cancelled && written > 0) note(t, "Cancelled after partial writes", "cancel:partial");
  const outcome = resolveOut(t.hasUnknown, written, t.cancelled);
  const status =
    error !== undefined
      ? errStatus(written, t.cancelled)
      : P.batchStatus(outcome, t.problems.length, t.skippedKinds.size, written, t.cancelled);
  const report: F.FillProducerReport = Object.freeze({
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
  return { report, commitSha, outcome, nodesWritten: t.nodesWritten, edgesWritten: t.edgesWritten };
}
const isAborted = (sig: AbortSignal): boolean => sig.aborted;
async function execBatch(s: RunState, req: string, p: P.AnyProducer, batch: F.FillBatch): Promise<P.ExecResult> {
  const [{ entities, relations }, t] = [P.splitIntents(batch.intents), makeTracker(p, req, batch.problems ?? [])];
  if (isAborted(s.signal)) {
    [t.cancelled, t.stopped] = [true, true];
    return finishTracker(t, p, batch.commitSha, "Cancelled");
  }
  try {
    await runLoop(s, t, entities, applyEntity);
    if (!t.stopped) await runLoop(s, t, relations, applyRelation);
    return finishTracker(t, p, batch.commitSha);
  } catch (err) {
    const msg = errMsg(err);
    if (isAborted(s.signal)) t.cancelled = true;
    note(t, msg, `err:${msg}`);
    return finishTracker(t, p, batch.commitSha, msg);
  }
}
const failOne = (p: P.AnyProducer, req: string, msg: string, cancelled: boolean): P.ExecResult => {
  const t = makeTracker(p, req, cancelled && msg === "Cancelled" ? [] : [{ producerId: p.id, message: msg }]);
  t.cancelled = cancelled;
  return finishTracker(t, p, "", msg);
};
const isAbortedErr = (err: unknown, sig: AbortSignal): boolean =>
  sig.aborted || (err instanceof Error && "code" in err && (err.code === "cancelled" || err.code === "access_revoked"));
const langOf = (rt: FillRt, input: F.FillRunInput): string =>
  rt.resolveContentLanguage?.(input.scope.graphId)?.trim() || input.contentLanguage?.trim() || "en";
async function runOne(s: RunState, rt: FillRt, input: F.FillRunInput, runId: string, p: P.AnyProducer) {
  const [req, sig] = [`${runId}:${p.id}`, pSig(s.signal, input.budget?.timeoutMs)];
  if (sig.aborted) return failOne(p, req, "Cancelled", true);
  try {
    const { scope, producers, ...pIn } = input;
    void [scope, producers];
    const pInput = { ...pIn, requestId: req };
    if ("prepare" in p) {
      return await runAgentFill(
        { ...(rt.ai ? { ai: rt.ai } : {}), ops: s.ops, catalog: s.catalog, agent: p, input: pInput, requestId: req, contentLanguage: langOf(rt, input), signal: sig, now: rt.now },
        (b, commitSig) => execBatch({ ...s, signal: commitSig }, req, p, b),
      );
    }
    return await execBatch({ ...s, signal: sig }, req, p, await p.run(pInput, { signal: sig, now: rt.now }));
  } catch (err) {
    return failOne(p, req, errMsg(err), isAbortedErr(err, sig));
  }
}
type RunAcc = { nodes: number; edges: number; sha: string; unknown: boolean; cancelled: boolean };
function recRes(acc: RunAcc, r: P.ExecResult, rs: F.FillProducerReport[], ps: F.FillProblem[], aborted: boolean) {
  rs.push(r.report);
  ps.push(...r.report.problems);
  [acc.sha, acc.nodes, acc.edges] = [acc.sha || r.commitSha, acc.nodes + r.nodesWritten, acc.edges + r.edgesWritten];
  [acc.unknown, acc.cancelled] = [acc.unknown || r.outcome === "unknown", acc.cancelled || r.outcome === "rolled_back" || aborted];
  return acc.unknown || acc.cancelled;
}
async function executeRun(rt: FillRt, input: F.FillRunInput, runId: string, signal: AbortSignal) {
  const startedAt = rt.now();
  const s: RunState = { ops: rt.ops, catalog: P.discoverKinds(rt.ops), refToId: new Map(), schemas: new Map(), signal };
  const { selected, skipped } = P.selectProducers(rt.producers, input.producers);
  const reports: F.FillProducerReport[] = [];
  const problems: F.FillProblem[] = skipped.map((id) => ({ producerId: id, message: `Producer not installed: ${id}` }));
  const acc: RunAcc = { nodes: 0, edges: 0, sha: input.source.commitSha ?? "", unknown: false, cancelled: false };
  for (const p of selected) {
    const state = p.mode === "agent" ? { ...s, refToId: new Map<string, string>() } : s;
    const pIn = p.mode === "agent" && acc.sha ? { ...input, source: { ...input.source, commitSha: acc.sha } } : input;
    if (recRes(acc, await runOne(state, rt, pIn, runId, p), reports, problems, s.signal.aborted)) break;
  }
  const outcome = resolveOut(acc.unknown, acc.nodes + acc.edges, acc.cancelled);
  return Object.freeze({
    runId,
    status: P.overallStatus(reports, outcome),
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
  const [states, ordered] = [new Map<string, GState>(), P.sortProducers(rt.producers)];
  const active = () => new Set(P.discoverKinds(rt.ops).writable.keys());
  return {
    producers: () => Object.freeze(ordered.map((p) => P.describeProducer(p, active()))),
    plan: (ids) => P.buildPlan(ordered, active(), ids),
    async run(input, signal) {
      const st = states.get(input.scope.graphId) ?? { running: 0, runs: 0 };
      states.set(input.scope.graphId, st);
      st.running += 1;
      try {
        const rep = await executeRun(
          rt,
          input,
          input.requestId ?? `fill-${crypto.randomUUID()}`,
          AbortSignal.any([rt.lifecycle, signal]),
        );
        [st.runs, st.lastRun] = [st.runs + 1, rep];
        return rep;
      } finally {
        st.running -= 1;
      }
    },
    status: (gid): F.FillStatus => {
      const s = states.get(gid);
      return Object.freeze(
        s ? { running: s.running > 0, runs: s.runs, ...(s.lastRun ? { lastRun: s.lastRun } : {}) } : { running: false, runs: 0 },
      );
    },
  };
}
