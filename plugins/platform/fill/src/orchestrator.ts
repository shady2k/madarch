import { AiError } from "@madarch/contract-ai";
import { fillReportStatus } from "@madarch/contract-fill";
import type * as F from "@madarch/contract-fill";
import type { Operations, RunPrincipal } from "@madarch/contract-operations";
import type { SourceSnapshot } from "@madarch/contract-source";
import * as FP from "@madarch/fill-plan";
import { runAgentFill, type AgentRt } from "./agent.ts";
import { applyEntity, applyRelation, makeTracker, note, type RunState, type WriteTracker } from "./executor.ts";
import { discoverKinds } from "./plan.ts";
type ResolveSrc = (source: F.FillSource, signal: AbortSignal, consumers: readonly string[]) => Promise<SourceSnapshot>;
type FillRt = AgentRt & {
  ops: Operations;
  producers: readonly FP.AnyProducer[];
  lifecycle: AbortSignal;
  resolveSource?: ResolveSrc | undefined;
};
const pSig = (b: AbortSignal, ms?: number) =>
  ms !== undefined && Number.isSafeInteger(ms) && ms > 0 ? AbortSignal.any([b, AbortSignal.timeout(ms)]) : b;
const FORB = "AI or required graph read permission unavailable (ai.use / graph.read)";
const errMsg = (e: unknown) =>
  e instanceof AiError
    ? e.code === "forbidden"
      ? FORB
      : `AI request failed (${e.code})`
    : "Fill producer or write failed";
const isAbortedErr = (e: unknown, s: AbortSignal): boolean =>
  s.aborted || (e instanceof AiError && (e.code === "cancelled" || e.code === "access_revoked"));
type LoopFn<T> = (st: RunState, tr: WriteTracker, i: T) => Promise<void>;
async function runLoop<T>(s: RunState, t: WriteTracker, items: readonly T[], fn: LoopFn<T>) {
  for (const i of items) {
    if (!s.signal.aborted) await fn(s, t, i);
    if (s.signal.aborted) {
      [t.cancelled, t.stopped] = [true, true];
      return;
    }
    if (t.stopped) return;
  }
}
const finT = (t: WriteTracker, p: FP.AnyProducer, commitSha: string, error?: string) => (
  t.cancelled && t.nodesWritten + t.edgesWritten > 0 && note(t, "Cancelled after partial writes"),
  FP.buildProducerReport(p, { ...t, commitSha, ...(error !== undefined ? { error } : {}) })
);
async function execBatch(s: RunState, req: string, p: FP.AnyProducer, batch: F.FillBatch): Promise<FP.ExecResult> {
  const [{ entities, relations }, t] = [FP.splitIntents(batch.intents), makeTracker(p, req, batch.problems ?? [])];
  try {
    await runLoop(s, t, entities, applyEntity);
    if (!t.stopped) await runLoop(s, t, relations, applyRelation);
    return finT(t, p, batch.commitSha);
  } catch (err) {
    const msg = errMsg(err);
    if (s.signal.aborted) t.cancelled = true;
    note(t, msg, `err:${msg}`);
    return finT(t, p, batch.commitSha, msg);
  }
}
async function runOne(
  s: RunState,
  rt: FillRt,
  input: F.FillRunInput,
  runId: string,
  p: FP.AnyProducer,
  snap?: SourceSnapshot,
) {
  const [req, sig] = [`${runId}:${p.id}`, pSig(s.signal, input.budget?.timeoutMs)];
  if (sig.aborted) return FP.failProducerResult(p, req, "Cancelled", true);
  try {
    const st = { ...s, signal: sig };
    if ("createSession" in p)
      return await runAgentFill(rt, st, p, { ...input, requestId: req }, (b, cs) =>
        execBatch({ ...s, signal: cs }, req, p, b),
      );
    const { scope, producers, ...detIn } = input;
    void [scope, producers];
    const availableKinds = new Set(st.catalog.writable.keys());
    const ctx = {
      signal: sig,
      now: rt.now,
      availableKinds,
      ...(snap && p.mode === "deterministic" ? { snapshot: snap } : {}),
    };
    return await execBatch(st, req, p, await p.run({ ...detIn, requestId: req }, ctx));
  } catch (err) {
    return FP.failProducerResult(p, req, errMsg(err), isAbortedErr(err, sig));
  }
}
const mkState = (rt: FillRt, signal: AbortSignal, rp?: RunPrincipal, inv?: Operations["invoke"]): RunState => {
  const ops = inv ? { list: () => rt.ops.list(), describe: (n: string) => rt.ops.describe(n), invoke: inv } : rt.ops;
  return {
    ops,
    catalog: discoverKinds(rt.ops),
    refToId: new Map(),
    schemas: new Map(),
    signal,
    runPrincipal: rp,
    scopedInvoke: inv,
  };
};
const stepIn = (i: F.FillRunInput, p: FP.AnyProducer, sha: string) =>
  p.mode === "agent" && sha ? { ...i, source: { ...i.source, commitSha: sha } } : i;
async function executeRun(
  rt: FillRt,
  input: F.FillRunInput,
  runId: string,
  signal: AbortSignal,
  rp?: RunPrincipal,
  inv?: Operations["invoke"],
) {
  const [startedAt, { selected, skipped }] = [rt.now(), FP.selectProducers(rt.producers, input.producers)];
  const detIds = selected.filter((p) => p.mode === "deterministic").map((p) => p.id);
  const snap = await rt.resolveSource?.(input.source, signal, detIds);
  const s = mkState(rt, signal, rp, inv);
  let usage: F.FillRunReport["usage"];
  s.usage = (snapshot) => (usage = FP.addUsage(usage, snapshot));
  const reports: F.FillProducerReport[] = [];
  const problems: F.FillProblem[] = skipped.map((id) => ({ producerId: id, message: `Producer not installed: ${id}` }));
  const acc = FP.createRunAcc(snap?.commitSha ?? input.source.commitSha ?? "");
  for (const p of selected) {
    const res = await runOne(
      p.mode === "agent" ? { ...s, refToId: new Map() } : s,
      rt,
      stepIn(input, p, acc.sha),
      runId,
      p,
      snap,
    );
    if (FP.recordExecResult(acc, res, reports, problems, s.signal.aborted)) break;
  }
  const outcome = FP.resolveFillOutcome(acc.unknown, acc.nodes + acc.edges, acc.cancelled);
  const status = fillReportStatus(reports, outcome);
  return FP.buildRunReport(runId, acc, status, startedAt, rt.now(), reports, problems, usage);
}
export function createFillService(rt: FillRt) {
  const states = new Map<string, { running: number; runs: number; lastRun?: F.FillRunReport }>();
  const ordered = FP.sortProducers(rt.producers);
  const active = () => new Set(discoverKinds(rt.ops).writable.keys());
  async function runP(input: F.FillRunInput, signal: AbortSignal, rp?: RunPrincipal, inv?: Operations["invoke"]) {
    const st = states.get(input.scope.graphId) ?? { running: 0, runs: 0 };
    states.set(input.scope.graphId, st);
    st.running += 1;
    try {
      const id = rp?.runId ?? input.requestId ?? `fill-${crypto.randomUUID()}`;
      const rep = await executeRun(rt, input, id, AbortSignal.any([rt.lifecycle, signal]), rp, inv);
      [st.runs, st.lastRun] = [st.runs + 1, rep];
      return rep;
    } finally {
      st.running -= 1;
    }
  }
  return {
    producers: () => Object.freeze(ordered.map((p) => FP.describeProducer(p, active()))),
    plan: (ids?: readonly string[]) => FP.buildPlan(ordered, active(), ids),
    run: (i: F.FillRunInput, s: AbortSignal) => runP(i, s),
    runWithPrincipal: runP,
    status: (gid: string) =>
      Object.freeze({
        ...states.get(gid),
        running: Boolean(states.get(gid)?.running),
        runs: states.get(gid)?.runs ?? 0,
      }),
  };
}
