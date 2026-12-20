import type { SourceSnapshot } from "@madarch/contract-source";
import type * as F from "@madarch/contract-fill";
import { fillReportStatus } from "@madarch/contract-fill";
import type { Operations } from "@madarch/contract-operations";
import { applyEntity, applyRelation, makeTracker, note, type RunState, type WriteTracker } from "./executor.ts";
import * as P from "./plan.ts";
type FillRt = {
  ops: Operations;
  producers: readonly F.FillProducer[];
  lifecycle: AbortSignal;
  now: () => string;
  resolveSource?:
    | ((source: F.FillSource, signal: AbortSignal, consumers: readonly string[]) => Promise<SourceSnapshot>)
    | undefined;
};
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
      Object.assign(t, { cancelled: true, stopped: true });
      return;
    }
    await fn(s, t, i);
    if (t.stopped) return;
  }
}
function finishTracker(t: WriteTracker, p: F.FillProducer, commitSha: string, error?: string): P.ExecResult {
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
async function execBatch(s: RunState, req: string, p: F.FillProducer, batch: F.FillBatch): Promise<P.ExecResult> {
  const [{ entities, relations }, t] = [P.splitIntents(batch.intents), makeTracker(p, req, batch.problems ?? [])];
  try {
    await runLoop(s, t, entities, applyEntity);
    if (!t.stopped) await runLoop(s, t, relations, applyRelation);
    return finishTracker(t, p, batch.commitSha);
  } catch (err) {
    const msg = errMsg(err);
    if (s.signal.aborted) t.cancelled = true;
    note(t, msg, `err:${msg}`);
    return finishTracker(t, p, batch.commitSha, msg);
  }
}
const failOne = (p: F.FillProducer, req: string, msg: string, cancelled: boolean): P.ExecResult => {
  const t = makeTracker(p, req, cancelled && msg === "Cancelled" ? [] : [{ producerId: p.id, message: msg }]);
  t.cancelled = cancelled;
  return finishTracker(t, p, "", msg);
};
async function runOne(
  s: RunState,
  rt: FillRt,
  input: F.FillRunInput,
  runId: string,
  p: F.FillProducer,
  snapshot?: SourceSnapshot,
  commitSha?: string,
) {
  const req = `${runId}:${p.id}`;
  if (s.signal.aborted) return failOne(p, req, "Cancelled", true);
  try {
    const { scope, producers, ...pIn } = input;
    void [scope, producers];
    const batch = await p.run(
      {
        ...pIn,
        source: p.mode === "agent" && commitSha ? { ...input.source, commitSha } : input.source,
        requestId: req,
      },
      {
        signal: pSig(s.signal, input.budget?.timeoutMs),
        now: rt.now,
        ...(snapshot && p.mode === "deterministic" ? { snapshot } : {}),
      },
    );
    return await execBatch(s, req, p, batch);
  } catch (err) {
    return failOne(p, req, errMsg(err), s.signal.aborted);
  }
}
async function executeRun(rt: FillRt, input: F.FillRunInput, runId: string, signal: AbortSignal) {
  const startedAt = rt.now();
  const { selected, skipped } = P.selectProducers(rt.producers, input.producers);
  const consumers = selected.filter((producer) => producer.mode === "deterministic").map((producer) => producer.id);
  const snapshot = await rt.resolveSource?.(input.source, signal, consumers);
  const s: RunState = { ops: rt.ops, catalog: P.discoverKinds(rt.ops), refToId: new Map(), schemas: new Map(), signal };
  const reports: F.FillProducerReport[] = [];
  const problems: F.FillProblem[] = skipped.map((id) => ({ producerId: id, message: `Producer not installed: ${id}` }));
  const sha = snapshot?.commitSha ?? input.source.commitSha ?? "";
  const acc = { nodes: 0, edges: 0, sha, unknown: false, cancelled: false };
  const rec = (r: P.ExecResult) => {
    reports.push(r.report);
    problems.push(...r.report.problems);
    [acc.sha, acc.nodes, acc.edges] = [acc.sha || r.commitSha, acc.nodes + r.nodesWritten, acc.edges + r.edgesWritten];
    [acc.unknown, acc.cancelled] = [
      acc.unknown || r.outcome === "unknown",
      acc.cancelled || r.outcome === "rolled_back" || s.signal.aborted,
    ];
    return acc.unknown || acc.cancelled;
  };
  for (const p of selected) {
    const isAgent = p.mode === "agent";
    const state = isAgent ? { ...s, refToId: new Map<string, string>() } : s;
    if (rec(await runOne(state, rt, input, runId, p, snapshot, acc.sha))) break;
  }
  const outcome = resolveOut(acc.unknown, acc.nodes + acc.edges, acc.cancelled);
  return Object.freeze({
    runId,
    startedAt,
    finishedAt: rt.now(),
    producers: Object.freeze(reports),
    problems: Object.freeze(problems),
    commitSha: acc.sha,
    nodesWritten: acc.nodes,
    edgesWritten: acc.edges,
    outcome,
    status: fillReportStatus(reports, outcome),
    skippedKinds: Object.freeze([...new Set(reports.flatMap((item) => item.skippedKinds))].sort()),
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
        const sig = AbortSignal.any([rt.lifecycle, signal]);
        const rep = await executeRun(rt, input, input.requestId ?? `fill-${crypto.randomUUID()}`, sig);
        st.runs += 1;
        st.lastRun = rep;
        return rep;
      } finally {
        st.running -= 1;
      }
    },
    status: (gid): F.FillStatus => {
      const { running = 0, runs = 0, lastRun } = states.get(gid) ?? {};
      return Object.freeze({ running: running > 0, runs, ...(lastRun ? { lastRun } : {}) });
    },
  };
}
