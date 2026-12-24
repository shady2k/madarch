import { AiError } from "@madarch/contract-ai";
import { fillReportStatus } from "@madarch/contract-fill";
import type * as F from "@madarch/contract-fill";
import type { Operations, RunPrincipal } from "@madarch/contract-operations";
import type { SourceSnapshot } from "@madarch/contract-source";
import * as FP from "@madarch/fill-plan";
import { runAgentFill, type AgentRt } from "./agent.ts";
import {
  applyEntity,
  applyRelation,
  loadSchema,
  makeTracker,
  note,
  type RunState,
  type WriteTracker,
} from "./executor.ts";
import { discoverKinds } from "./plan.ts";
type ResolveSrc = (
  source: F.FillSource,
  signal: AbortSignal,
  consumers: readonly string[],
  workspace: string,
) => Promise<SourceSnapshot>;
type FillRt = AgentRt & {
  ops: Operations;
  producers: readonly FP.AnyProducer[];
  lifecycle: AbortSignal;
  producerEnabled?: ((workspaceId: string, producerId: string) => boolean) | undefined;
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
function expandOwnerRefs(intents: readonly F.FillIntent[], selected: ReadonlySet<string>): Set<string> {
  const byRef = new Map(intents.flatMap((i) => (i.intent === "entity" ? [[i.ref, i] as const] : [])));
  const keep = new Set([...byRef.values()].filter((i) => selected.has(i.entityKind)).map((i) => i.ref));
  for (const ref of keep) {
    const owner = byRef.get(ref)?.ownerRef;
    if (owner && byRef.has(owner)) keep.add(owner);
  }
  return keep;
}
function selectedBatch(batch: F.FillBatch, kinds: F.FillRunInput["kinds"]): F.FillBatch {
  if (!kinds) return batch;
  const selected = new Set(kinds);
  const keep = expandOwnerRefs(batch.intents, selected);
  return {
    ...batch,
    intents: batch.intents.filter((i) =>
      i.intent === "entity" ? keep.has(i.ref) : selected.has(i.fromKind) && selected.has(i.toKind),
    ),
  };
}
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
async function requiredOwnerKind(
  s: RunState,
  kindByPrefix: ReadonlyMap<string, string>,
  kind: string,
): Promise<string | undefined> {
  const prefix = s.catalog.writable.get(kind);
  const sc = prefix ? await loadSchema(s, prefix) : undefined;
  const target = sc?.keyEdge && !sc.keyEdge.optional ? sc.keyEdge.target : undefined;
  return target ? kindByPrefix.get(target) : undefined;
}
async function expandRequiredKinds(
  s: RunState,
  kinds: F.FillRunInput["kinds"],
): Promise<readonly string[] | undefined> {
  if (!kinds) return undefined;
  const kindByPrefix = new Map([...s.catalog.writable.entries()].map(([kind, prefix]) => [prefix, kind]));
  const expanded = new Set(kinds);
  for (const kind of expanded) {
    const ownerKind = await requiredOwnerKind(s, kindByPrefix, kind);
    if (ownerKind) expanded.add(ownerKind);
  }
  return [...expanded];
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
    const effectiveKinds = await expandRequiredKinds(st, input.kinds);
    if ("createSession" in p)
      return await runAgentFill(rt, st, p, { ...input, requestId: req }, (b, cs) =>
        execBatch({ ...s, signal: cs }, req, p, selectedBatch(b, effectiveKinds)),
      );
    const { scope, producers, kinds, mode, ...detIn } = input;
    void [scope, producers, kinds, mode];
    const availableKinds = new Set(effectiveKinds ?? st.catalog.writable.keys());
    const ctx = {
      signal: sig,
      now: rt.now,
      availableKinds,
      ...(snap && p.mode === "deterministic" ? { snapshot: snap } : {}),
    };
    return await execBatch(st, req, p, selectedBatch(await p.run({ ...detIn, requestId: req }, ctx), effectiveKinds));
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
const workspaceProducers = (rt: FillRt, id: string | undefined) =>
  id === undefined || !rt.producerEnabled ? rt.producers : rt.producers.filter((p) => rt.producerEnabled?.(id, p.id));
function producersFor(rt: FillRt, input: F.FillRunInput) {
  const producers = workspaceProducers(rt, input.scope.graphId);
  const requested = input.producers ?? (input.mode === "agent" ? producers.map((p) => p.id) : undefined);
  const eligible = input.mode === "deterministic" ? producers.filter((p) => p.mode === "deterministic") : producers;
  const result = FP.selectProducers(eligible, requested);
  if (input.mode === "agent" && !result.selected.some((p) => p.mode === "agent"))
    throw new Error("No agent fill producer is available");
  return result;
}
function withSnapshot(input: F.FillRunInput, snap?: SourceSnapshot): F.FillRunInput {
  if (!snap || !input.source.connectionId) return input;
  return {
    ...input,
    source: { ...input.source, repository: snap.repository, kind: snap.kind === "git" ? "git-repo" : "directory" },
  };
}
async function executeRun(
  rt: FillRt,
  input: F.FillRunInput,
  runId: string,
  signal: AbortSignal,
  rp?: RunPrincipal,
  inv?: Operations["invoke"],
) {
  const [startedAt, { selected, skipped }] = [rt.now(), producersFor(rt, input)];
  const detIds = selected.filter((p) => p.mode === "deterministic").map((p) => p.id);
  const snap = await rt.resolveSource?.(input.source, signal, detIds, input.scope.graphId);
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
      stepIn(withSnapshot(input, snap), p, acc.sha),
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
  const ordered = (workspaceId?: string) => FP.sortProducers(workspaceProducers(rt, workspaceId));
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
    producers: (workspaceId?: string) =>
      Object.freeze(ordered(workspaceId).map((p) => FP.describeProducer(p, active()))),
    plan: (ids?: readonly string[], workspaceId?: string) => FP.buildPlan(ordered(workspaceId), active(), ids),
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
