import { AiError } from "@madarch/contract-ai";
import { fillReportStatus, requiresAiProducer } from "@madarch/contract-fill";
import type * as F from "@madarch/contract-fill";
import type { Operations, RunPrincipal } from "@madarch/contract-operations";
import type { SourceSnapshot } from "@madarch/contract-source";
import * as FP from "@madarch/fill-plan";
import { runAgentFill, type AgentRt } from "./agent.ts";
import { executeIntents, loadSchema, makeTracker, note, type RunState, type WriteTracker } from "./executor.ts";
import { discoverKinds } from "./plan.ts";
type ResolveSrc = (
  source: F.FillSource,
  signal: AbortSignal,
  consumers: readonly string[],
  workspace: string,
) => Promise<SourceSnapshot>;
type ProgressSink = (runId: string, event: F.FillPlanEvent) => Promise<void>;
type FillRt = AgentRt & {
  changed?: ((workspaceId: string) => Promise<void>) | undefined;
  onProgress?: ProgressSink | undefined;
  maxConcurrency?: number | undefined;
  ops: Operations;
  producers: readonly FP.AnyProducer[];
  lifecycle: AbortSignal;
  producerEnabled?: ((workspaceId: string, producerId: string) => boolean) | undefined;
  resolveSource?: ResolveSrc | undefined;
};
// Default bounded parallelism when runtime does not specify maxConcurrency.
const DEFAULT_MAX_CONCURRENCY = 4;
const resolveMaxConcurrency = (value: number | undefined): number =>
  value !== undefined && Number.isSafeInteger(value) && value > 0 ? value : DEFAULT_MAX_CONCURRENCY;
const pSig = (b: AbortSignal, ms?: number) =>
  ms !== undefined && Number.isSafeInteger(ms) && ms > 0 ? AbortSignal.any([b, AbortSignal.timeout(ms)]) : b;
const FORB = "AI or required graph read permission unavailable (ai.use / graph.read)";
const errMsg = (e: unknown) =>
  e instanceof AiError
    ? e.code === "forbidden"
      ? FORB
      : `AI request failed (${e.code})`
    : e instanceof Error && e.message
      ? e.message
      : "Fill producer or write failed";
const isAbortedErr = (e: unknown, s: AbortSignal): boolean =>
  s.aborted || (e instanceof AiError && (e.code === "cancelled" || e.code === "access_revoked"));
const finT = (t: WriteTracker, p: FP.AnyProducer, commitSha: string, error?: string) => (
  t.cancelled && t.nodesWritten + t.edgesWritten > 0 && note(t, "Cancelled after partial writes"),
  FP.buildProducerReport(p, { ...t, commitSha, ...(error !== undefined ? { error } : {}) })
);
function selectedBatch(batch: F.FillBatch, kinds: readonly string[] | undefined): F.FillBatch {
  if (!kinds) return batch;
  const selected = new Set(kinds);
  return {
    ...batch,
    intents: batch.intents.filter((i) =>
      i.intent === "entity" ? selected.has(i.entityKind) : selected.has(i.fromKind) && selected.has(i.toKind),
    ),
  };
}
async function execBatch(
  s: RunState,
  runId: string,
  req: string,
  p: FP.AnyProducer,
  batch: F.FillBatch,
): Promise<FP.ExecResult> {
  const [{ entities, relations }, t] = [FP.splitIntents(batch.intents), makeTracker(p, req, batch.problems ?? [])];
  try {
    await executeIntents(s, t, runId, entities, relations);
    return finT(t, p, batch.commitSha);
  } catch (err) {
    const msg = errMsg(err);
    if (s.signal.aborted) t.cancelled = true;
    note(t, msg, `err:${msg}`);
    return finT(t, p, batch.commitSha, msg);
  }
}
async function resolveRequiredOwners(
  s: RunState,
  producers: readonly FP.AnyProducer[],
  requestedKinds?: readonly string[],
): Promise<Record<string, string>> {
  const kindByPrefix = new Map([...s.catalog.writable.entries()].map(([k, pf]) => [pf, k]));
  const owners: Record<string, string> = {};
  const hasWildcard = !requestedKinds && producers.some((p) => p.produces === "*");
  const queue = hasWildcard
    ? [...s.catalog.writable.keys()]
    : [...new Set(requestedKinds ?? producers.flatMap((p) => (p.produces === "*" ? [] : [...p.produces])))];
  const visited = new Set<string>();
  while (queue.length > 0) {
    const kind = queue.shift()!;
    if (visited.has(kind)) continue;
    visited.add(kind);
    const prefix = s.catalog.writable.get(kind);
    if (!prefix) continue;
    const sc = await loadSchema(s, prefix);
    const target = sc?.keyEdge && (!sc.keyEdge.optional || sc.keyEdge.requiredForFill) ? sc.keyEdge.target : undefined;
    const ownerKind = target ? kindByPrefix.get(target) : undefined;
    if (ownerKind) {
      owners[kind] = ownerKind;
      if (!visited.has(ownerKind)) queue.push(ownerKind);
    }
  }
  return owners;
}
const withKinds = (input: F.FillRunInput, kinds: readonly string[] | undefined, requestId: string) =>
  kinds ? { ...input, kinds, requestId } : { ...input, requestId };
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
const workspaceProducers = (rt: FillRt, id: string | undefined) =>
  id === undefined || !rt.producerEnabled ? rt.producers : rt.producers.filter((p) => rt.producerEnabled?.(id, p.id));
function withSnapshot(input: F.FillRunInput, snap?: SourceSnapshot): F.FillRunInput {
  if (!snap || !input.source.connectionId) return input;
  return {
    ...input,
    source: { ...input.source, repository: snap.repository, kind: snap.kind === "git" ? "git-repo" : "directory" },
  };
}
const FATAL_DIAG = new Set<F.FillPlanDiagnostic["code"]>(["cycle", "unknown_dependency", "coverage_conflict"]);
export function assertPlanRunnable(plan: F.FillPlan): void {
  const fatal = plan.diagnostics.find((d) => FATAL_DIAG.has(d.code));
  if (fatal) throw new Error(fatal.message);
  if (plan.blockedByAi) throw new Error(plan.blockedByAi.message);
}
export function assertAiMutationAllowed(startedWithAi: boolean, node: F.FillPlanNode): void {
  if (!startedWithAi && node.requiresAi)
    throw new Error(`Dynamic plan change cannot introduce AI-requiring step "${node.id}" in a run started without AI`);
}
async function runProducer(
  s: RunState,
  rt: FillRt,
  input: F.FillRunInput,
  runId: string,
  req: string,
  p: FP.AnyProducer,
  effectiveKinds: readonly string[] | undefined,
  snap: SourceSnapshot | undefined,
  serializeWrite: <T>(fn: () => Promise<T>) => Promise<T>,
  onUsage?: (u: NonNullable<F.FillRunReport["usage"]>) => void,
): Promise<FP.ExecResult> {
  const sig = pSig(s.signal, input.budget?.timeoutMs);
  if (sig.aborted) return FP.failProducerResult(p, req, "Cancelled", true);
  try {
    const st = onUsage ? { ...s, signal: sig, usage: onUsage } : { ...s, signal: sig };
    if ("createSession" in p)
      return await runAgentFill(
        rt,
        requiresAiProducer(p) ? { ...st, refToId: new Map() } : st,
        p,
        withKinds(input, effectiveKinds, req),
        (b, cs) =>
          serializeWrite(() => execBatch({ ...s, signal: cs }, runId, req, p, selectedBatch(b, effectiveKinds))),
      );
    const { scope, producers, kinds, ...detIn } = input;
    void [scope, producers, kinds];
    const availableKinds = new Set(effectiveKinds ?? st.catalog.writable.keys());
    const batch = await p.run(
      { ...detIn, requestId: req },
      { signal: sig, now: rt.now, availableKinds, ...(snap ? { snapshot: snap } : {}) },
    );
    return await serializeWrite(() => execBatch(st, runId, req, p, selectedBatch(batch, effectiveKinds)));
  } catch (err) {
    return FP.failProducerResult(p, req, errMsg(err), isAbortedErr(err, sig));
  }
}
function createEmitter(onProgress: ProgressSink | undefined, runId: string, now: () => string) {
  let chain = Promise.resolve();
  let seq = 0;
  let failure: unknown;
  let failed = false;
  const emit = (ev: F.FillPlanEvent) => {
    if (!onProgress || failed) return;
    chain = chain
      .then(() => {
        if (failed) return;
        return onProgress(runId, ev);
      })
      .catch((err) => {
        if (!failed) {
          failed = true;
          failure = err;
        }
      });
  };
  const log = (level: F.FillLogLevel, source: string, message: string, nodeId?: string, detail?: unknown) =>
    emit({
      version: "1.0.0",
      type: "log",
      runId,
      entry: {
        id: `${runId}:log:${seq++}`,
        sequence: seq,
        runId,
        ...(nodeId ? { nodeId } : {}),
        at: now(),
        level,
        source,
        message,
        ...(detail !== undefined ? { detail } : {}),
      },
    });
  return {
    emit,
    log,
    failed: () => failed,
    flush: async () => {
      await chain;
      if (failed) throw failure;
    },
  };
}
function createWriteLock() {
  let chain: Promise<unknown> = Promise.resolve();
  return <T>(fn: () => Promise<T>): Promise<T> => {
    const next = chain.then(fn, fn);
    chain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };
}
async function executeRun(
  rt: FillRt,
  input: F.FillRunInput,
  runId: string,
  signal: AbortSignal,
  rp?: RunPrincipal,
  inv?: Operations["invoke"],
): Promise<F.FillRunReport> {
  const startedAt = rt.now();
  const s = mkState(rt, signal, rp, inv);
  const producers = workspaceProducers(rt, input.scope.graphId);
  const active = new Set(s.catalog.writable.keys());
  const selectedForPlan = FP.selectProducers(producers, input.producers).selected;
  const requiredOwners = await resolveRequiredOwners(s, selectedForPlan, input.kinds);
  const aiAvailable = Boolean(rt.ai);
  const unit = input.source.connectionId ?? input.source.repository ?? input.source.path ?? "default";
  const plan = FP.buildDagPlan(producers, active, {
    ...(input.producers ? { producerIds: input.producers } : {}),
    ...(input.kinds ? { kinds: input.kinds } : {}),
    requiredOwners,
    unit,
    aiAvailable,
  });
  const emitter = createEmitter(rt.onProgress, runId, rt.now);
  emitter.emit({ version: "1.0.0", type: "plan.initialized", runId, nodes: plan.nodes, diagnostics: plan.diagnostics });
  assertPlanRunnable(plan);

  const runProducers = plan.producers.map((d) => producers.find((p) => p.id === d.id)!).filter(Boolean);
  const snapIds = runProducers
    .filter((p) => p.capabilities?.includes("snapshot") || !requiresAiProducer(p))
    .map((p) => p.id);
  const snap = await rt.resolveSource?.(input.source, signal, snapIds, input.scope.graphId);
  const resolvedInput = withSnapshot(input, snap);

  let usage: F.FillUsage | undefined;
  const reports: F.FillProducerReport[] = [];
  const problems: F.FillProblem[] = plan.skipped.map((id) => ({
    producerId: id,
    message: `Producer not installed: ${id}`,
  }));
  const acc = FP.createRunAcc(snap?.commitSha ?? input.source.commitSha ?? "");
  const nodeMap = new Map(plan.nodes.map((n) => [n.id, n]));
  const setNode = (id: string, patch: Partial<F.FillPlanNode>) => {
    const prev = nodeMap.get(id)!;
    const next = Object.freeze({ ...prev, ...patch });
    nodeMap.set(id, next);
    emitter.emit({ version: "1.0.0", type: "node.updated", runId, node: next });
    return next;
  };
  const writeLock = createWriteLock();
  const producerById = new Map(runProducers.map((p) => [p.id, p]));
  const maxConcurrency = resolveMaxConcurrency(rt.maxConcurrency);
  const maxTokens = input.budget?.maxTokens;
  const maxTurns = input.budget?.maxTurns;
  const budgetPool = {
    spentTokens: 0,
    reservedTokens: 0,
    spentTurns: 0,
    reservedTurns: 0,
  };
  type Reservation = { tokens: number; turns: number };
  const remainingAiNodes = (excludeId?: string) => {
    let count = 0;
    for (const node of nodeMap.values()) {
      if (node.id === excludeId) continue;
      if (node.requiresAi && (node.status === "pending" || node.status === "waiting")) count += 1;
    }
    return count;
  };
  const reserveBudget = (
    n: F.FillPlanNode,
    p: FP.AnyProducer,
  ): { error?: string; res?: Reservation; budget?: F.FillBudget } => {
    if (!requiresAiProducer(p)) return { ...(resolvedInput.budget ? { budget: resolvedInput.budget } : {}) };
    const shareDiv = 1 + remainingAiNodes(n.id);
    let tokens = 0;
    let turns = 0;
    if (maxTokens !== undefined) {
      const avail = maxTokens - budgetPool.spentTokens - budgetPool.reservedTokens;
      if (avail <= 0) return { error: "AI token budget exhausted" };
      tokens = Math.max(1, Math.floor(avail / shareDiv));
      budgetPool.reservedTokens += tokens;
    }
    if (maxTurns !== undefined) {
      const availTurns = maxTurns - budgetPool.spentTurns - budgetPool.reservedTurns;
      if (availTurns <= 0) {
        budgetPool.reservedTokens -= tokens;
        return { error: "AI turn budget exhausted" };
      }
      turns = Math.max(1, Math.floor(availTurns / shareDiv));
      budgetPool.reservedTurns += turns;
    }
    const budget: F.FillBudget = {
      ...(resolvedInput.budget ?? {}),
      ...(maxTokens !== undefined ? { maxTokens: tokens } : {}),
      ...(maxTurns !== undefined ? { maxTurns: turns } : {}),
    };
    return { res: { tokens, turns }, budget };
  };
  const releaseBudget = (res: Reservation | undefined, nodeTokens: number | null) => {
    if (!res) return;
    budgetPool.reservedTokens -= res.tokens;
    budgetPool.reservedTurns -= res.turns;
    if (maxTokens !== undefined) budgetPool.spentTokens += Math.max(0, nodeTokens ?? res.tokens);
    if (maxTurns !== undefined) budgetPool.spentTurns += 1;
  };
  const expandedKinds = input.kinds
    ? (() => {
        const set = new Set(input.kinds);
        for (const k of set) {
          const owner = requiredOwners[k];
          if (owner) set.add(owner);
        }
        return [...set];
      })()
    : undefined;
  const launchNode = (n: F.FillPlanNode): Promise<FP.ExecResult> => {
    const p = producerById.get(n.pluginId)!;
    const req = `${runId}:${n.id}`;
    const { error: budgetErr, res: reservation, budget } = reserveBudget(n, p);
    if (budgetErr) {
      const res = FP.failProducerResult(p, req, budgetErr, false);
      FP.recordExecResult(acc, res, reports, problems, s.signal.aborted);
      return Promise.resolve(res);
    }
    const effKinds = n.kind !== "*" ? [n.kind] : expandedKinds;
    const baseInput = budget ? { ...resolvedInput, budget } : resolvedInput;
    const stepInput =
      requiresAiProducer(p) && acc.sha
        ? { ...baseInput, source: { ...baseInput.source, commitSha: acc.sha } }
        : baseInput;
    let nodeTokens: number | null = null;
    const captureNodeUsage = (snapshot: NonNullable<F.FillRunReport["usage"]>) => {
      usage = FP.addUsage(usage, snapshot);
      if (snapshot.totalTokens != null) nodeTokens = (nodeTokens ?? 0) + snapshot.totalTokens;
    };
    return runProducer(s, rt, stepInput, runId, req, p, effKinds, snap, writeLock, captureNodeUsage)
      .then((res) => {
        FP.recordExecResult(acc, res, reports, problems, s.signal.aborted);
        return res;
      })
      .finally(() => {
        releaseBudget(reservation, nodeTokens);
      });
  };

  // Bounded-concurrency DAG scheduler
  const done = (st: F.FillPlanNodeStatus) => st === "done" || st === "failed" || st === "skipped";
  const inFlight = new Set<Promise<void>>();
  const runNode = async (id: string) => {
    const n = nodeMap.get(id)!;
    setNode(id, { status: "running" });
    emitter.log("info", n.pluginId, `Started ${n.title}`, id);
    const res = await launchNode(n);
    const ok =
      res.report.status === "completed" ||
      (res.report.status === "partial" && res.outcome !== "unknown" && !res.report.error);
    const status: F.FillPlanNodeStatus = res.outcome === "rolled_back" ? "skipped" : ok ? "done" : "failed";
    const counters = Object.freeze({
      ...FP.zeroCounters(),
      created: res.report.nodes + res.report.edges,
      skipped: res.report.skippedKinds.length,
      errors: res.report.error ? 1 : 0,
    });
    setNode(id, {
      status,
      counters,
      ...(res.report.error ? { error: res.report.error } : {}),
      ...(res.outcome === "rolled_back" ? { skipReason: "cancelled" } : {}),
      summary: res.report.error ?? `${res.report.nodes} nodes, ${res.report.edges} edges`,
    });
    emitter.log(status === "failed" ? "error" : "info", n.pluginId, `Finished ${n.title}: ${status}`, id);
  };

  while (true) {
    if (emitter.failed()) break;
    let progressed = false;
    for (const n of nodeMap.values()) {
      if (done(n.status) || n.status === "running") continue;
      if (s.signal.aborted) {
        setNode(n.id, { status: "skipped", skipReason: "cancelled" });
        progressed = true;
        continue;
      }
      const depStates = n.dependsOn.map((d) => nodeMap.get(d)?.status ?? "skipped");
      if (depStates.some((st) => st === "failed" || st === "skipped")) {
        setNode(n.id, { status: "skipped", skipReason: "dependency_unavailable" });
        progressed = true;
        continue;
      }
      if (depStates.every((st) => st === "done") && n.status === "waiting") {
        setNode(n.id, { status: "pending" });
        progressed = true;
      }
      if (nodeMap.get(n.id)!.status === "pending" && inFlight.size < maxConcurrency) {
        const p = runNode(n.id).finally(() => inFlight.delete(p));
        inFlight.add(p);
        progressed = true;
      }
    }
    if (inFlight.size > 0) {
      await Promise.race(inFlight);
      continue;
    }
    if (!progressed) break;
  }
  await emitter.flush();
  const outcome = FP.resolveFillOutcome(acc.unknown, acc.nodes + acc.edges, acc.cancelled);
  const status = fillReportStatus(reports, outcome);
  const finalNodes = Object.freeze([...nodeMap.values()]);
  const counters = finalNodes.reduce((sum, n) => FP.sumCounters(sum, n.counters), FP.zeroCounters());
  const sources: readonly F.FillSourceRevision[] = acc.sha
    ? [
        Object.freeze({
          id: input.source.connectionId ?? input.source.path ?? "source",
          kind: input.source.kind,
          revision: acc.sha,
        }),
      ]
    : [];
  const actions: F.FillRunActions = Object.freeze({
    stop: false,
    retry: status !== "completed",
    retrySelected: status !== "completed",
  });
  return FP.buildRunReport(runId, acc, status, startedAt, rt.now(), reports, problems, usage, {
    nodes: finalNodes,
    counters,
    sources,
    diagnostics: plan.diagnostics,
    actions,
  });
}
export function createFillService(rt: FillRt) {
  const states = new Map<string, { running: number; runs: number; lastRun?: F.FillRunReport }>();
  const ordered = (workspaceId?: string) =>
    [...workspaceProducers(rt, workspaceId)].sort((a, b) => a.id.localeCompare(b.id));
  const active = () => new Set(discoverKinds(rt.ops).writable.keys());
  async function runP(input: F.FillRunInput, signal: AbortSignal, rp?: RunPrincipal, inv?: Operations["invoke"]) {
    const st = states.get(input.scope.graphId) ?? { running: 0, runs: 0 };
    states.set(input.scope.graphId, st);
    st.running += 1;
    void rt.changed?.(input.scope.graphId).catch(() => {});
    try {
      const id = rp?.runId ?? input.requestId ?? `fill-${crypto.randomUUID()}`;
      const rep = await executeRun(rt, input, id, AbortSignal.any([rt.lifecycle, signal]), rp, inv);
      [st.runs, st.lastRun] = [st.runs + 1, rep];
      return rep;
    } finally {
      st.running -= 1;
      void rt.changed?.(input.scope.graphId).catch(() => {});
    }
  }
  return {
    producers: (workspaceId?: string) =>
      Object.freeze(ordered(workspaceId).map((p) => FP.describeProducer(p, active()))),
    plan: (
      ids?: readonly string[],
      workspaceId?: string,
      kinds?: readonly string[],
      requiredOwners?: Readonly<Record<string, string>>,
    ) => FP.buildPlan(ordered(workspaceId), active(), ids, kinds, requiredOwners, Boolean(rt.ai)),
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
