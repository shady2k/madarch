import { z } from "zod";
import { AiError } from "@madarch/contract-ai";
import { fillReportStatus, requiresAiProducer } from "@madarch/contract-fill";
import type * as F from "@madarch/contract-fill";
import type { Operations, RunPrincipal } from "@madarch/contract-operations";
import type { SourceSnapshot } from "@madarch/contract-source";
import * as FP from "@madarch/fill-plan";
import { runAgentSession, type AgentRt } from "./agent.ts";
import {
  commitPlans,
  executeIntents,
  loadSchema,
  makeTracker,
  note,
  type RunState,
  type WriteTracker,
} from "./executor.ts";
import {
  buildHandoffNotes,
  collectAiWave,
  CONTEXT_STOP_RATIO,
  CONTEXT_WARN_RATIO,
  DEFAULT_CONTINUOUS_MAX_TURNS,
  DEFAULT_CONTINUOUS_TIMEOUT_MS,
  evaluateSessionRotation,
  loadFrontierHandoff,
  saveFrontierHandoff,
  type HandoffCtx,
} from "./handoff.ts";
import { discoverKinds } from "./plan.ts";
import { validateSourceLocators } from "./source-locator.ts";
import en from "../locales/en.json";
import ru from "../locales/ru.json";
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
  prepareStatement?:
    | undefined
    | ((
        input: Parameters<NonNullable<RunState["prepareStatement"]>>[0] & { language: string; author: string },
        ...args: [label: string, binding?: Parameters<NonNullable<RunState["prepareStatement"]>>[2]]
      ) => ReturnType<NonNullable<RunState["prepareStatement"]>>);
  producers: readonly FP.AnyProducer[];
  lifecycle: AbortSignal;
  producerEnabled?: ((workspaceId: string, producerId: string) => boolean) | undefined;
  resolveSource?: ResolveSrc | undefined;
  handoffStore?: F.FillHandoffStore | undefined;
  runDeterministic?: (<T>(producerId: string, fn: () => Promise<T>) => Promise<T>) | undefined;
};
// Default bounded parallelism when runtime does not specify maxConcurrency.
const DEFAULT_MAX_CONCURRENCY = 4;
const resolveMaxConcurrency = (value: number | undefined): number =>
  value !== undefined && Number.isSafeInteger(value) && value > 0 ? value : DEFAULT_MAX_CONCURRENCY;
const pSig = (b: AbortSignal, ms?: number) =>
  ms !== undefined && Number.isSafeInteger(ms) && ms > 0 ? AbortSignal.any([b, AbortSignal.timeout(ms)]) : b;
const appendDeniedProblem = (res: FP.ExecResult, producerId: string, lastDenied?: string): FP.ExecResult =>
  !lastDenied
    ? res
    : {
        ...res,
        report: Object.freeze({
          ...res.report,
          problems: Object.freeze([
            ...res.report.problems,
            Object.freeze({ producerId, message: `Last denied tool: ${lastDenied}` }),
          ]),
        }),
      };
const FORB = "AI or required graph read permission unavailable (ai.use / graph.read)";
const thrownError = z
  .instanceof(Error)
  .catch(() => new Error())
  .optional();
const errMsg = (e: Error | undefined) =>
  e instanceof AiError
    ? e.code === "forbidden"
      ? e.message.trim()
        ? `AI forbidden: ${e.message}`
        : FORB
      : `AI request failed (${e.code})`
    : e?.message
      ? e.message
      : "Fill producer or write failed";
const isAbortedErr = (e: Error | undefined, s: AbortSignal): boolean =>
  s.aborted || (e instanceof AiError && (e.code === "cancelled" || e.code === "access_revoked"));
const finT = (t: WriteTracker, p: FP.AnyProducer, commitSha: string, error?: string) => (
  t.cancelled && t.nodesWritten + t.edgesWritten > 0 && note(t, "Cancelled after partial writes"),
  FP.buildProducerReport(p, { ...t, commitSha, ...(error !== undefined ? { error } : {}) })
);
const sourceUnit = (source?: F.FillSource) =>
  source ? (source.connectionId ?? source.repository ?? source.path ?? "default") : "default";
async function checkAiAvailable(rt: FillRt, workspaceId: string | undefined, signal: AbortSignal): Promise<boolean> {
  if (!rt.ai) return false;
  if (!rt.ai.isAvailable || !workspaceId) return true;
  return rt.ai.isAvailable(workspaceId, signal);
}
function splitBatchForKinds(
  batch: F.FillBatch,
  kinds: readonly string[] | undefined,
  plannedKinds: ReadonlySet<string> | undefined,
  stripSessionGapWarnings = false,
  atomic = false,
): { readonly batch: F.FillBatch; readonly crossRelations: readonly F.FillRelationIntent[] } {
  if (!kinds) return { batch, crossRelations: [] };
  const selected = new Set(kinds);
  const intents: F.FillIntent[] = [];
  const crossRelations: F.FillRelationIntent[] = [];
  for (const i of batch.intents) {
    if (i.intent === "entity") {
      if (selected.has(i.entityKind)) intents.push(i);
    } else if (atomic && i.toWhere) {
      if (selected.has(i.fromKind)) intents.push(i);
    } else if (i.fromKind === i.toKind) {
      if (selected.has(i.fromKind)) intents.push(i);
    } else if (selected.has(i.fromKind) || selected.has(i.toKind)) {
      if (!plannedKinds || (plannedKinds.has(i.fromKind) && plannedKinds.has(i.toKind))) {
        crossRelations.push(i);
      }
    }
  }
  const problems =
    stripSessionGapWarnings && batch.problems
      ? batch.problems.filter((pr) => !/unresolved gaps/i.test(pr.message))
      : batch.problems;
  return {
    batch: { ...batch, intents, ...(problems !== undefined ? { problems } : {}) },
    crossRelations,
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
    if (s.planned) {
      if (t.problems.length) throw new Error(t.problems[0]?.message ?? "AI fill planning failed");
      await commitPlans(s, t, s.planned);
    }
    return finT(t, p, batch.commitSha);
  } catch (caught) {
    const err = thrownError.parse(caught);
    const msg = errMsg(err);
    if (s.signal.aborted) t.cancelled = true;
    note(t, msg, `err:${msg}`);
    return finT(t, p, batch.commitSha, msg);
  }
}
async function resolveRequiredParentGroups(
  s: RunState,
  producers: readonly FP.AnyProducer[],
  requestedKinds?: readonly string[],
): Promise<Record<string, readonly (readonly string[])[]>> {
  const kindByPrefix = new Map([...s.catalog.writable.entries()].map(([k, pf]) => [pf, k]));
  const groups: Record<string, readonly (readonly string[])[]> = {};
  const hasWildcard = !requestedKinds && producers.some((p) => p.produces === "*");
  const producedKinds = new Set(
    producers.flatMap((p) => (p.produces === "*" ? [...s.catalog.writable.keys()] : [...p.produces])),
  );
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
    const parents: string[][] = [];
    for (const dependency of sc?.dag?.dependencies ?? []) {
      const targets = dependency.targets.map((target) => kindByPrefix.get(target) ?? target);
      const produced = targets.filter((parent) => producedKinds.has(parent));
      if (dependency.requiredForFillOnly && !produced.length) continue;
      // Prefer selected producers to gap-fill nodes for alternatives.
      const candidates = produced.length ? produced : targets;
      parents.push(candidates);
      queue.push(...candidates);
    }
    if (parents.length) groups[kind] = parents;
  }
  return groups;
}
const withKinds = (input: F.FillRunInput, kinds: readonly string[] | undefined, requestId: string) =>
  kinds ? { ...input, kinds, requestId } : { ...input, requestId };
const mkState = (rt: FillRt, signal: AbortSignal, rp?: RunPrincipal, inv?: Operations["invoke"]): RunState => {
  const ops = inv ? { list: () => rt.ops.list(), describe: (n: string) => rt.ops.describe(n), invoke: inv } : rt.ops;
  return {
    ops,
    catalog: discoverKinds(rt.ops),
    refToId: new Map(),
    committedByKind: new Map(),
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
const deterministicProducers = (producers: readonly FP.AnyProducer[]): readonly FP.AnyProducer[] =>
  producers.filter((p) => p.coverage !== "gaps" && !requiresAiProducer(p));
async function preparePlan(
  rt: FillRt,
  s: RunState,
  workspaceId: string | undefined,
  producerIds: readonly string[] | undefined,
  kinds: readonly string[] | undefined,
  source: F.FillSource | undefined,
  assignments?: Readonly<Record<string, string>>,
) {
  const requested = workspaceProducers(rt, workspaceId);
  const deterministic = producerIds !== undefined && producerIds.length === 0;
  const producers = deterministic ? deterministicProducers(requested) : requested;
  const active = new Set(s.catalog.writable.keys());
  const planIds = deterministic ? undefined : producerIds;
  const selectedForPlan = FP.selectProducers(producers, planIds).selected;
  const requiredParentGroups = await resolveRequiredParentGroups(s, selectedForPlan, kinds);
  const aiAvailable = await checkAiAvailable(rt, workspaceId, s.signal);
  const unit = sourceUnit(source);
  const plan = FP.buildDagPlan(producers, active, {
    ...(planIds ? { producerIds: planIds } : {}),
    ...(kinds ? { kinds } : {}),
    ...(assignments ? { assignments } : {}),
    requiredParentGroups,
    unit,
    aiAvailable,
  });
  return { producers, active, requiredParentGroups, aiAvailable, unit, plan: Object.freeze({ ...plan, aiAvailable }) };
}
async function executeAgentBatch(
  s: RunState,
  runId: string,
  req: string,
  producer: FP.AnyProducer,
  batch: F.FillBatch,
): Promise<FP.ExecResult> {
  const isolated = {
    ...s,
    refToId: new Map(s.refToId),
    committedByKind: new Map([...s.committedByKind].map(([kind, refs]) => [kind, new Map(refs)])),
  };
  const result = await execBatch({ ...isolated, planned: [] }, runId, req, producer, batch);
  if (result.outcome === "committed" && !result.report.error) {
    for (const [ref, id] of isolated.refToId) s.refToId.set(ref, id);
    for (const [kind, refs] of isolated.committedByKind) s.committedByKind.set(kind, refs);
  }
  return result;
}

function collectAgentBatch(
  s: RunState,
  rt: FillRt,
  input: F.FillRunInput,
  p: FP.AnyProducer,
  snapshot: SourceSnapshot | undefined,
  req: string,
  onToolDenied?: (reason: string) => void,
) {
  const agent = { ...s, refToId: new Map<string, string>() };
  return p.run(input, {
    signal: s.signal,
    now: rt.now,
    availableKinds: new Set(input.kinds ?? s.catalog.writable.keys()),
    ...(snapshot ? { snapshot } : {}),
    runAgentSession: (create) => runAgentSession(rt, agent, input, create, { sessionId: req, onToolDenied }),
  });
}
function collectSourceBatch(
  s: RunState,
  rt: FillRt,
  input: F.FillRunInput,
  p: FP.AnyProducer,
  snapshot: SourceSnapshot | undefined,
  runId: string,
  cache: Map<string, Promise<F.FillBatch>>,
) {
  const cached = cache.get(p.id);
  if (cached) return cached;
  const { scope, producers, kinds, ...deterministic } = input;
  void [scope, producers, kinds];
  const availableKinds = new Set(
    p.produces === "*"
      ? s.catalog.writable.keys()
      : [...p.produces, ...(p.reads ?? [])].filter((kind) => s.catalog.writable.has(kind)),
  );
  const pending = p
    .run(
      { ...deterministic, requestId: `${runId}:${p.id}` },
      {
        signal: s.signal,
        now: rt.now,
        availableKinds,
        ...(snapshot ? { snapshot } : {}),
      },
    )
    .then((batch) => {
      if (p.capabilities?.includes("snapshot")) validateSourceLocators(batch, snapshot);
      return batch;
    });
  cache.set(p.id, pending);
  return pending;
}
function statementPreparer(rt: FillRt, scope: F.FillScope): NonNullable<RunState["prepareStatement"]> {
  const prepare = rt.prepareStatement;
  if (!prepare) throw new Error("Missing statement preparer");
  const language = rt.lang?.(scope.graphId) ?? "en";
  return (fact, label, binding) => prepare({ ...fact, language, author: scope.subject }, label, binding);
}
function executeRelationBatch(
  rt: FillRt,
  scope: F.FillScope,
  s: RunState,
  runId: string,
  req: string,
  producer: FP.AnyProducer,
  batch: F.FillBatch,
) {
  const run = () => execBatch(s, runId, req, producer, batch);
  if (!requiresAiProducer(producer)) return rt.runDeterministic?.(producer.id, run) ?? run();
  if (!rt.prepareStatement) return run();
  return executeAgentBatch({ ...s, prepareStatement: statementPreparer(rt, scope) }, runId, req, producer, batch);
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
  batchCache: Map<string, Promise<F.FillBatch>>,
  plannedKinds: ReadonlySet<string> | undefined,
  onCrossRelations: (p: FP.AnyProducer, commitSha: string, rels: readonly F.FillRelationIntent[]) => void,
  onUsage?: (u: NonNullable<F.FillRunReport["usage"]>) => void,
): Promise<FP.ExecResult> {
  const sig = pSig(s.signal, input.budget?.timeoutMs);
  if (sig.aborted) return FP.failProducerResult(p, req, "Cancelled", true);
  let lastDenied: string | undefined;
  try {
    const st = { ...s, signal: sig, usage: onUsage };
    const isAi = requiresAiProducer(p);
    const batch = await (isAi
      ? collectAgentBatch(st, rt, withKinds(input, effectiveKinds, req), p, snap, req, (reason) => {
          lastDenied = reason;
        })
      : collectSourceBatch(st, rt, input, p, snap, runId, batchCache));
    st.signal.throwIfAborted();
    if (isAi && rt.prepareStatement) {
      st.prepareStatement = statementPreparer(rt, input.scope);
      return await serializeWrite(() => executeAgentBatch(st, runId, req, p, batch));
    }
    const split = splitBatchForKinds(batch, effectiveKinds, plannedKinds);
    if (split.crossRelations.length > 0) onCrossRelations(p, batch.commitSha, split.crossRelations);
    if (isAi) {
      return await serializeWrite(() => execBatch(st, runId, req, p, split.batch));
    }
    const runDet = rt.runDeterministic;
    return await serializeWrite(() =>
      runDet
        ? runDet(p.id, () => execBatch(st, runId, req, p, split.batch))
        : execBatch(st, runId, req, p, split.batch),
    );
  } catch (caught) {
    const err = thrownError.parse(caught);
    return appendDeniedProblem(FP.failProducerResult(p, req, errMsg(err), isAbortedErr(err, sig)), p.id, lastDenied);
  }
}
function logPresentation(sourceLocales: F.FillProducer["locales"], code: keyof typeof en) {
  return {
    code,
    ...(sourceLocales && { sourceLocales }),
    locales: { en: { title: en[code] }, ru: { title: ru[code] } },
  };
}
function createEmitter(
  onProgress: ProgressSink | undefined,
  runId: string,
  now: () => string,
  producers: readonly FP.AnyProducer[],
) {
  const sourceLocales = new Map(producers.map((producer) => [producer.id, producer.locales]));
  let chain = Promise.resolve();
  let seq = 0;
  let rethrowFailure: (() => never) | undefined;
  const emit = (ev: F.FillPlanEvent) => {
    if (!onProgress || rethrowFailure) return;
    chain = chain
      .then(() => {
        if (rethrowFailure) return;
        return onProgress(runId, ev);
      })
      .catch((err) => {
        rethrowFailure ??= () => {
          throw err;
        };
      });
  };
  const log = (level: F.FillLogLevel, source: string, key: keyof typeof en, message: string, nodeId?: string) =>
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
        ...logPresentation(sourceLocales.get(source), key),
      },
    });
  return {
    emit,
    log,
    failed: () => rethrowFailure !== undefined,
    flush: async () => {
      await chain;
      rethrowFailure?.();
    },
  };
}
function createWriteLock() {
  let chain = Promise.resolve();
  return <T>(fn: () => Promise<T>): Promise<T> => {
    const next = chain.then(fn, fn);
    chain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };
}
const done = (st: F.FillPlanNodeStatus) => st === "done" || st === "failed" || st === "skipped";
function exhaustedRelationError(
  groups: readonly (readonly (F.FillPlanNode | undefined)[])[],
  error: string | undefined,
): string | undefined {
  return groups.every((group) => group.every((candidate) => !candidate || done(candidate.status))) ? error : undefined;
}
function* alternativeKindSets(
  groups: readonly (readonly (F.FillPlanNode | undefined)[])[],
  kinds: ReadonlySet<string>,
  treatAsDone?: ReadonlySet<string>,
): Generator<ReadonlySet<string>> {
  const [group, ...rest] = groups;
  if (!group) {
    yield kinds;
    return;
  }
  for (const kind of new Set(
    group
      .filter((candidate) => candidate && (candidate.status === "done" || treatAsDone?.has(candidate.id)))
      .map((candidate) => candidate?.kind),
  )) {
    if (kind) yield* alternativeKindSets(rest, new Set([...kinds, kind]), treatAsDone);
  }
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
  const runAc = new AbortController();
  const effSignal = AbortSignal.any([signal, runAc.signal]);
  const s = mkState(rt, effSignal, rp, inv);
  const { producers, requiredParentGroups, plan } = await preparePlan(
    rt,
    s,
    input.scope.graphId,
    input.producers,
    input.kinds,
    input.source,
    input.assignments,
  );
  const emitter = createEmitter(rt.onProgress, runId, rt.now, producers);
  emitter.emit({ version: "1.0.0", type: "plan.initialized", runId, nodes: plan.nodes, diagnostics: plan.diagnostics });
  assertPlanRunnable(plan);

  const runProducers = plan.producers.map((d) => producers.find((p) => p.id === d.id)!).filter(Boolean);
  const snapIds = runProducers
    .filter((p) => p.capabilities?.includes("snapshot") || !requiresAiProducer(p))
    .map((p) => p.id);
  const snap = await rt.resolveSource?.(input.source, effSignal, snapIds, input.scope.graphId);
  const resolvedInput = withSnapshot(input, snap);

  let usage: F.FillUsage | undefined;
  const reports: F.FillProducerReport[] = [];
  const problems: F.FillProblem[] = plan.skipped.map((id) => ({
    producerId: id,
    message: `Producer not installed: ${id}`,
  }));
  const acc = FP.createRunAcc(snap?.commitSha ?? input.source.commitSha ?? "");
  const nodeMap = new Map(plan.nodes.map((n) => [n.id, n]));
  const plannedKinds = plan.nodes.some((n) => n.status !== "skipped" && n.kind === "*")
    ? undefined
    : new Set(plan.nodes.filter((n) => n.status !== "skipped").map((n) => n.kind));
  const setNode = (id: string, patch: Partial<F.FillPlanNode>) => {
    const prev = nodeMap.get(id)!;
    const next = Object.freeze({ ...prev, ...patch });
    nodeMap.set(id, next);
    emitter.emit({ version: "1.0.0", type: "node.updated", runId, node: next });
    return next;
  };
  const writeLock = createWriteLock();
  const batchCache = new Map<string, Promise<F.FillBatch>>();
  type PendingCrossRelation = { producer: FP.AnyProducer; commitSha: string; rel: F.FillRelationIntent };
  type PendingPairBucket = { fromKind: string; toKind: string; entries: PendingCrossRelation[] };
  type FailedCrossRelation = { fromKind: string; toKind: string; relationType: string; message: string };
  const pairKey = (fromKind: string, toKind: string) => `${fromKind}\0${toKind}`;
  const seenCrossRelations = new Set<string>();
  const pendingByPair = new Map<string, PendingPairBucket>();
  const failedByPair = new Map<string, FailedCrossRelation>();
  let firstFailedCrossRelation: FailedCrossRelation | undefined;
  const onCrossRelations = (p: FP.AnyProducer, commitSha: string, rels: readonly F.FillRelationIntent[]) => {
    for (const rel of rels) {
      const key = `${p.id}:${rel.relationType}:${rel.fromRef}:${rel.toRef}`;
      if (seenCrossRelations.has(key)) continue;
      seenCrossRelations.add(key);
      const pk = pairKey(rel.fromKind, rel.toKind);
      let bucket = pendingByPair.get(pk);
      if (!bucket) {
        bucket = { fromKind: rel.fromKind, toKind: rel.toKind, entries: [] };
        pendingByPair.set(pk, bucket);
      }
      bucket.entries.push({ producer: p, commitSha, rel });
    }
  };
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
  const inFlight = new Set<Promise<void>>();
  const readyAiNodes = (excludeId?: string) => {
    let count = 0;
    for (const node of nodeMap.values()) {
      if (node.id === excludeId) continue;
      if (node.requiresAi && node.status === "pending") count += 1;
    }
    return count;
  };
  const reserveBudget = (
    n: F.FillPlanNode,
    p: FP.AnyProducer,
  ): { error?: string; res?: Reservation; budget?: F.FillBudget } => {
    if (!requiresAiProducer(p)) return { ...(resolvedInput.budget ? { budget: resolvedInput.budget } : {}) };
    const availableSlots = Math.max(1, maxConcurrency - inFlight.size);
    const shareDiv = Math.max(1, Math.min(availableSlots, 1 + readyAiNodes(n.id)));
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
        const queue = [...set];
        while (queue.length > 0) {
          const k = queue.shift()!;
          for (const owner of (requiredParentGroups[k] ?? []).flat()) {
            if (set.has(owner)) continue;
            set.add(owner);
            queue.push(owner);
          }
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
    return runProducer(
      s,
      rt,
      stepInput,
      runId,
      req,
      p,
      effKinds,
      snap,
      writeLock,
      batchCache,
      plannedKinds,
      onCrossRelations,
      captureNodeUsage,
    )
      .then((res) => {
        FP.recordExecResult(acc, res, reports, problems, s.signal.aborted);
        return res;
      })
      .finally(() => {
        releaseBudget(reservation, nodeTokens);
      });
  };
  const getNotDoneKinds = (): Set<string> => {
    const notDoneKinds = new Set<string>();
    for (const n of nodeMap.values()) {
      if (n.status !== "done") notDoneKinds.add(n.kind);
    }
    return notDoneKinds;
  };
  const hasReadyCrossRelation = (depKinds?: ReadonlySet<string>, notDoneKinds?: ReadonlySet<string>): boolean => {
    if (pendingByPair.size === 0 || s.signal.aborted || emitter.failed()) return false;
    const pendingKinds = notDoneKinds ?? getNotDoneKinds();
    if (depKinds && !depKinds.has("*") && depKinds.size * depKinds.size <= pendingByPair.size) {
      for (const fromKind of depKinds) {
        if (pendingKinds.has(fromKind)) continue;
        for (const toKind of depKinds) {
          if (pendingKinds.has(toKind)) continue;
          if (pendingByPair.has(pairKey(fromKind, toKind))) return true;
        }
      }
      return false;
    }
    for (const bucket of pendingByPair.values()) {
      if (pendingKinds.has(bucket.fromKind) || pendingKinds.has(bucket.toKind)) continue;
      if (!depKinds || depKinds.has("*") || (depKinds.has(bucket.fromKind) && depKinds.has(bucket.toKind))) {
        return true;
      }
    }
    return false;
  };
  const findFailedCrossRelation = (depKinds: ReadonlySet<string>): FailedCrossRelation | undefined => {
    if (failedByPair.size === 0 || depKinds.size === 0) return undefined;
    if (depKinds.has("*")) return firstFailedCrossRelation;
    if (depKinds.size * depKinds.size <= failedByPair.size) {
      for (const fromKind of depKinds) {
        for (const toKind of depKinds) {
          const hit = failedByPair.get(pairKey(fromKind, toKind));
          if (hit) return hit;
        }
      }
      return undefined;
    }
    for (const rel of failedByPair.values()) {
      if (depKinds.has(rel.fromKind) && depKinds.has(rel.toKind)) return rel;
    }
    return undefined;
  };
  const hasPendingCrossRelation = (depKinds: ReadonlySet<string>): boolean => {
    if (pendingByPair.size === 0 || depKinds.size === 0) return false;
    if (depKinds.has("*")) return true;
    if (depKinds.size * depKinds.size <= pendingByPair.size) {
      for (const fromKind of depKinds) {
        for (const toKind of depKinds) {
          if (pendingByPair.has(pairKey(fromKind, toKind))) return true;
        }
      }
      return false;
    }
    for (const bucket of pendingByPair.values()) {
      if (depKinds.has(bucket.fromKind) && depKinds.has(bucket.toKind)) return true;
    }
    return false;
  };
  let relationFlushSeq = 0;
  const flushReadyCrossRelations = async () => {
    if (pendingByPair.size === 0 || s.signal.aborted || emitter.failed()) return;
    const notDoneKinds = new Set<string>();
    for (const n of nodeMap.values()) {
      if (n.status !== "done") notDoneKinds.add(n.kind);
    }
    const byProducer = new Map<
      string,
      { producer: FP.AnyProducer; commitSha: string; intents: F.FillRelationIntent[] }
    >();
    for (const [pk, bucket] of pendingByPair) {
      if (notDoneKinds.has(bucket.fromKind) || notDoneKinds.has(bucket.toKind)) continue;
      pendingByPair.delete(pk);
      for (const entry of bucket.entries) {
        const pid = entry.producer.id;
        let group = byProducer.get(pid);
        if (!group) {
          group = { producer: entry.producer, commitSha: entry.commitSha, intents: [] };
          byProducer.set(pid, group);
        }
        group.intents.push(entry.rel);
      }
    }
    for (const [pid, group] of byProducer) {
      if (s.signal.aborted || emitter.failed()) break;
      const reqId = `${runId}:${pid}:relations:${String(relationFlushSeq++)}`;
      const batch: F.FillBatch = { producerId: pid, commitSha: group.commitSha, intents: group.intents };
      const res = await writeLock(() => executeRelationBatch(rt, input.scope, s, runId, reqId, group.producer, batch));
      FP.recordExecResult(acc, res, reports, problems, s.signal.aborted);
      const relFailed =
        res.outcome !== "committed" ||
        res.report.status === "failed" ||
        Boolean(res.report.error) ||
        res.report.problems.length > 0;
      if (relFailed) {
        const message =
          res.report.error ?? res.report.problems[0]?.message ?? `Relation batch write failed (${res.outcome})`;
        for (const rel of group.intents) {
          const pk = pairKey(rel.fromKind, rel.toKind);
          if (!failedByPair.has(pk)) {
            const failed: FailedCrossRelation = {
              fromKind: rel.fromKind,
              toKind: rel.toKind,
              relationType: rel.relationType,
              message,
            };
            failedByPair.set(pk, failed);
            firstFailedCrossRelation ??= failed;
          }
        }
      }
    }
  };
  const isNodeOk = (res: FP.ExecResult, nodeKind: string): boolean => {
    if (res.report.status === "completed") return true;
    if (res.report.status !== "partial" || res.outcome !== "committed" || res.report.error) return false;
    if (nodeKind !== "*" && res.report.skippedKinds.includes(nodeKind)) return false;
    if (res.report.problems.some((pr) => /missing owner|unreadable|unavailable/i.test(pr.message))) return false;
    return res.report.nodes + res.report.edges > 0 || res.report.problems.length === 0;
  };

  // Bounded-concurrency DAG scheduler
  const done = (st: F.FillPlanNodeStatus) => st === "done" || st === "failed" || st === "skipped";
  const handoffCtx: HandoffCtx = { store: rt.handoffStore, cache: new Map() };
  const producerSessionSeq = new Map<string, number>();
  const pendingReservationProducers = new Set<string>();
  const finishNodeState = (id: string, p: FP.AnyProducer, res: FP.ExecResult) => {
    const n = nodeMap.get(id)!;
    const ok = isNodeOk(res, n.kind);
    const status: F.FillPlanNodeStatus = res.outcome === "rolled_back" ? "skipped" : ok ? "done" : "failed";
    const counters = Object.freeze({
      ...FP.zeroCounters(),
      created: res.report.nodes + res.report.edges,
      skipped: res.report.skippedKinds.length,
      errors: res.report.error || status === "failed" ? 1 : 0,
    });
    setNode(id, {
      status,
      counters,
      ...(res.report.error ? { error: res.report.error } : {}),
      ...(res.outcome === "rolled_back" ? { skipReason: "cancelled" } : {}),
      summary: res.report.error ?? `${res.report.nodes} nodes, ${res.report.edges} edges`,
    });
    emitter.log(
      status === "failed" ? "error" : "info",
      p.id,
      `log-finished-${status}`,
      `Finished ${n.title}: ${status}`,
      id,
    );
    return status;
  };
  const runAiWave = async (producerId: string, initialWave: F.FillPlanNode[]) => {
    const p = producerById.get(producerId)!;
    const timeoutMs = input.budget?.timeoutMs ?? DEFAULT_CONTINUOUS_TIMEOUT_MS;
    const sessionMaxTurns = input.budget?.maxTurns ?? DEFAULT_CONTINUOUS_MAX_TURNS;
    const waveStartedAt = Date.now();
    let remaining = [...initialWave];
    const completedKinds: string[] = [];
    let sessionNumber = producerSessionSeq.get(producerId) ?? 0;
    let totalTurns = 0;
    let consecutiveBoundaryAborts = 0;
    const MAX_BOUNDARY_RETRIES = 2;
    const sharedRefToId = new Map<string, string>();

    const commitAiBatch = (st: RunState, reqId: string, batch: F.FillBatch): Promise<FP.ExecResult> => {
      if (rt.prepareStatement) {
        st.prepareStatement = statementPreparer(rt, input.scope);
        return writeLock(() => executeAgentBatch(st, runId, reqId, p, batch));
      }
      return writeLock(() => execBatch(st, runId, reqId, p, batch));
    };

    const persistHandoff = (
      reason: F.FillHandoffReason,
      remainingKinds: readonly string[],
      details: {
        modelNote?: string | undefined;
        contextRatio?: number | undefined;
        commitSha?: string | undefined;
        sessionTokens: number | null;
      },
    ) =>
      saveFrontierHandoff(
        handoffCtx,
        s,
        input.scope,
        Object.freeze({
          runId,
          producerId,
          sessionNumber,
          completedKinds: Object.freeze([...completedKinds]),
          remainingKinds: Object.freeze([...remainingKinds]),
          frontierKinds: Object.freeze([...remainingKinds]),
          reason,
          notes: buildHandoffNotes({
            reason,
            completedKinds,
            remainingKinds,
            modelNote: details.modelNote,
            contextRatio: details.contextRatio,
          }),
          commitSha: details.commitSha || acc.sha,
          updatedAt: rt.now(),
          ...(details.contextRatio !== undefined ? { contextRatio: details.contextRatio } : {}),
          totalTokens: details.sessionTokens,
          turnsUsed: totalTurns,
        }),
      );

    try {
      while (remaining.length > 0 && !s.signal.aborted && !emitter.failed()) {
        const priorHandoff = await loadFrontierHandoff(handoffCtx, s, input.scope, runId, producerId);
        // Keep session numbering monotonically increasing across all waves for (runId, producerId).
        sessionNumber = Math.max(producerSessionSeq.get(producerId) ?? 0, priorHandoff?.sessionNumber ?? 0) + 1;
        producerSessionSeq.set(producerId, sessionNumber);
        pendingReservationProducers.delete(producerId);
        const frontierKinds = remaining.map((n) => n.kind);
        const hasWildcard = frontierKinds.includes("*");
        const effKinds = hasWildcard ? expandedKinds : frontierKinds;
        const sessionId = `${runId}:${producerId}:s${String(sessionNumber)}`;
        const availableSlots = Math.max(1, maxConcurrency - inFlight.size);
        const otherReadyProducers = new Set<string>(pendingReservationProducers);
        for (const node of nodeMap.values()) {
          const isReady =
            node.status === "pending" ||
            (node.status === "waiting" && node.dependsOn.every((d) => nodeMap.get(d)?.status === "done"));
          if (node.requiresAi && node.pluginId !== producerId && isReady) {
            otherReadyProducers.add(node.pluginId);
          }
        }
        const shareDiv = Math.max(1, Math.min(availableSlots, 1 + otherReadyProducers.size));
        const rawAvailTokens =
          maxTokens !== undefined ? maxTokens - budgetPool.spentTokens - budgetPool.reservedTokens : undefined;
        if (rawAvailTokens !== undefined && rawAvailTokens <= 0) {
          const msg = "AI token budget exhausted";
          for (const n of remaining) {
            const res = FP.failProducerResult(p, `${runId}:${n.id}`, msg, false);
            FP.recordExecResult(acc, res, reports, problems, s.signal.aborted);
            finishNodeState(n.id, p, res);
          }
          break;
        }
        const availTokens =
          rawAvailTokens !== undefined ? Math.max(1, Math.floor(rawAvailTokens / shareDiv)) : undefined;
        const rawAvailTurns =
          maxTurns !== undefined ? maxTurns - budgetPool.spentTurns - budgetPool.reservedTurns : undefined;
        if (rawAvailTurns !== undefined && rawAvailTurns <= 0) {
          const msg = "AI turn budget exhausted";
          for (const n of remaining) {
            const res = FP.failProducerResult(p, `${runId}:${n.id}`, msg, false);
            FP.recordExecResult(acc, res, reports, problems, s.signal.aborted);
            finishNodeState(n.id, p, res);
          }
          break;
        }
        const availTurns = rawAvailTurns !== undefined ? Math.max(1, Math.floor(rawAvailTurns / shareDiv)) : undefined;
        const effectiveSessionMaxTurns =
          availTurns !== undefined ? Math.min(availTurns, sessionMaxTurns) : sessionMaxTurns;
        const sessionBudget: F.FillBudget = {
          ...(resolvedInput.budget ?? {}),
          ...(availTokens !== undefined ? { maxTokens: availTokens } : {}),
          maxTurns: effectiveSessionMaxTurns,
          timeoutMs,
        };
        if (availTokens !== undefined) budgetPool.reservedTokens += availTokens;
        if (availTurns !== undefined) budgetPool.reservedTurns += availTurns;

        const baseInput = { ...resolvedInput, budget: sessionBudget };
        const stepInput = acc.sha ? { ...baseInput, source: { ...baseInput.source, commitSha: acc.sha } } : baseInput;
        const agentInput = withKinds(stepInput, effKinds, sessionId);
        for (const n of remaining) {
          if (n.status !== "running") setNode(n.id, { status: "running" });
          emitter.log("info", p.id, "log-started", `Started ${n.title} (session ${String(sessionNumber)})`, n.id);
        }

        // Per-session AbortController and timeout window separate from run signal s.signal.
        const sessionAc = new AbortController();
        const sessionTimeoutSig = AbortSignal.timeout(timeoutMs);
        const sessionSig = AbortSignal.any([s.signal, sessionTimeoutSig, sessionAc.signal]);
        let sessionTokens: number | null = null;
        let sessionUsagePartial = false;
        let sessionTurns = 0;
        let sessionContextWindow: { readonly used: number; readonly size: number } | undefined;
        let warned70Live = false;
        let sessionBoundaryReason: F.FillHandoffReason | undefined;
        let sessionNotify: ((message: string) => Promise<void>) | undefined;
        let sessionLastDenied: string | undefined;

        const captureSessionUsage = (snapshot: NonNullable<F.FillRunReport["usage"]>) => {
          usage = FP.addUsage(usage, snapshot);
          if (snapshot.status !== "complete") sessionUsagePartial = true;
          if (snapshot.totalTokens != null) sessionTokens = (sessionTokens ?? 0) + snapshot.totalTokens;
        };
        const captureContextWindow = (cw: { readonly used: number; readonly size: number }) => {
          sessionContextWindow = cw;
          if (cw.size <= 0) return;
          const ratio = cw.used / cw.size;
          if (ratio >= CONTEXT_WARN_RATIO && !warned70Live) {
            warned70Live = true;
            const warnMsg = `Context window reached ${String(Math.round(ratio * 100))}% (context_warn_70); flush/submit current results before 80% stop`;
            if (sessionNotify) {
              emitter.log("warn", p.id, "log-context-warning-queued", `${warnMsg} (queued for turn boundary)`);
              void sessionNotify(warnMsg).catch(() => undefined);
            } else {
              emitter.log(
                "warn",
                p.id,
                "log-context-warning-unavailable",
                `${warnMsg} (provider does not support live notify)`,
              );
            }
          }
          if (ratio >= CONTEXT_STOP_RATIO && !sessionAc.signal.aborted) {
            sessionBoundaryReason = "context_limit_80";
            sessionAc.abort(new AiError("cancelled", "context_limit_80"));
          }
        };
        const captureTurn = () => {
          sessionTurns += 1;
          if (sessionTurns > effectiveSessionMaxTurns && !sessionAc.signal.aborted) {
            sessionBoundaryReason = "max_turns";
            sessionAc.abort(new AiError("cancelled", "max_turns"));
          }
        };

        const st: RunState = { ...s, signal: sessionSig, refToId: sharedRefToId, usage: captureSessionUsage };
        const availableKinds = new Set(agentInput.kinds ?? st.catalog.writable.keys());

        let batch: F.FillBatch | undefined;
        let runErr: Error | undefined;
        try {
          batch = await p.run(agentInput, {
            signal: sessionSig,
            now: rt.now,
            availableKinds,
            ...(snap ? { snapshot: snap } : {}),
            runAgentSession: (create) =>
              runAgentSession(rt, st, agentInput, create, {
                sessionId,
                frontier: effKinds ?? frontierKinds,
                ...(priorHandoff ? { handoff: priorHandoff } : {}),
                commitSignal: s.signal,
                onUsage: captureSessionUsage,
                onContextWindow: captureContextWindow,
                onTurn: captureTurn,
                onToolDenied: (reason) => {
                  sessionLastDenied = reason;
                },
                onNotifyReady: (fn) => {
                  sessionNotify = fn;
                },
              }),
          });
        } catch (err) {
          runErr = thrownError.parse(err);
        } finally {
          const turnsThisSession = Math.max(1, sessionTurns);
          totalTurns += turnsThisSession;
          if (availTokens !== undefined) budgetPool.reservedTokens -= availTokens;
          if (availTurns !== undefined) budgetPool.reservedTurns -= availTurns;
          if (maxTokens !== undefined && availTokens !== undefined) {
            // Only a complete usage report can release unused reservation; partial or missing usage stays conservatively charged.
            const chargedTokens =
              sessionTokens !== null && !sessionUsagePartial
                ? sessionTokens
                : Math.max(availTokens, sessionTokens ?? 0);
            budgetPool.spentTokens += Math.max(0, chargedTokens);
          }
          if (maxTurns !== undefined) budgetPool.spentTurns += turnsThisSession;
        }

        const timedOut = sessionTimeoutSig.aborted && !s.signal.aborted;
        const boundaryReason = sessionBoundaryReason ?? (timedOut ? "timeout" : undefined);

        if (runErr !== undefined || !batch) {
          if (boundaryReason && !s.signal.aborted) {
            const contextRatio =
              sessionContextWindow && sessionContextWindow.size > 0
                ? sessionContextWindow.used / sessionContextWindow.size
                : undefined;
            const saved = await persistHandoff(boundaryReason, frontierKinds, { contextRatio, sessionTokens });
            const where = saved ? "saved handoff to graph" : "handoff kept in run memory (graph write unavailable)";
            const canContinueBudget =
              (maxTokens === undefined || maxTokens - budgetPool.spentTokens - budgetPool.reservedTokens > 0) &&
              (maxTurns === undefined || maxTurns - budgetPool.spentTurns - budgetPool.reservedTurns > 0);
            const retryableBoundary =
              boundaryReason === "context_limit_80" || boundaryReason === "timeout" || boundaryReason === "max_turns";
            if (retryableBoundary && canContinueBudget && consecutiveBoundaryAborts < MAX_BOUNDARY_RETRIES) {
              consecutiveBoundaryAborts += 1;
              emitter.log(
                "warn",
                p.id,
                "log-boundary-retry",
                `Session ${String(sessionNumber)} stopped at boundary (${boundaryReason}); ${where} and opening next session for ${String(frontierKinds.length)} remaining kinds`,
              );
              continue;
            }
            emitter.log(
              "warn",
              p.id,
              "log-boundary-stop",
              `Session ${String(sessionNumber)} stopped at boundary (${boundaryReason}); ${where} for ${String(frontierKinds.length)} remaining kinds`,
            );
            const msg = `Session stopped at boundary (${boundaryReason}) before completing kind`;
            for (const n of remaining) {
              const res = FP.failProducerResult(p, `${runId}:${n.id}`, msg, false);
              FP.recordExecResult(acc, res, reports, problems, false);
              finishNodeState(n.id, p, res);
            }
            break;
          }
          const msg = errMsg(runErr);
          const aborted = isAbortedErr(runErr, s.signal);
          for (const n of remaining) {
            const res = appendDeniedProblem(
              FP.failProducerResult(p, `${runId}:${n.id}`, msg, aborted),
              p.id,
              sessionLastDenied,
            );
            FP.recordExecResult(acc, res, reports, problems, s.signal.aborted);
            finishNodeState(n.id, p, res);
          }
          break;
        }

        const tokenBudgetExceeded = Boolean(batch.problems?.some((pr) => /token budget/i.test(pr.message)));
        const isPartial = Boolean(batch.problems?.some((pr) => /unresolved gaps|partial/i.test(pr.message)));
        const hasExplicitCompletedKinds = Array.isArray(batch.completedKinds);
        const completedKindSet = new Set<string>(
          hasExplicitCompletedKinds
            ? batch.completedKinds
            : batch.intents
                .filter((intent): intent is F.FillEntityIntent => intent.intent === "entity")
                .map((intent) => intent.entityKind),
        );
        const entityIntentKinds = new Set<string>(
          batch.intents
            .filter((intent): intent is F.FillEntityIntent => intent.intent === "entity")
            .map((intent) => intent.entityKind),
        );

        const contextLimit80 =
          sessionContextWindow !== undefined &&
          sessionContextWindow.size > 0 &&
          sessionContextWindow.used / sessionContextWindow.size >= CONTEXT_STOP_RATIO;
        const splitMode = Boolean(batch.handoff) || isPartial || contextLimit80 || Boolean(boundaryReason);
        const nextRemaining: F.FillPlanNode[] = [];
        const deferredIds = new Set<string>();
        let anyClosedInSession = false;
        let anyCommittedInSession = false;
        const writeState: RunState = { ...s, signal: s.signal, refToId: sharedRefToId, usage: captureSessionUsage };

        for (const n of remaining) {
          // Re-check parent readiness in case an earlier node in this wave failed/skipped or was deferred.
          const parentFailed = n.dependsOn.some((depId) => {
            const st = nodeMap.get(depId)?.status;
            return st === "failed" || st === "skipped";
          });
          const anyGroupFailed = (n.dependsOnAny ?? []).some((group) =>
            group.every((depId) => {
              const st = nodeMap.get(depId)?.status;
              return st === "failed" || st === "skipped";
            }),
          );
          if (parentFailed || anyGroupFailed) {
            setNode(n.id, { status: "skipped", skipReason: "dependency_unavailable" });
            emitter.log("warn", p.id, "log-dependency-skipped", `Skipped ${n.title}: dependency unavailable`, n.id);
            continue;
          }
          const parentDeferred = n.dependsOn.some((depId) => deferredIds.has(depId));
          const anyGroupDeferred =
            (n.dependsOnAny ?? []).length > 0 &&
            (n.dependsOnAny ?? []).some((group) =>
              group.every((depId) => {
                const st = nodeMap.get(depId)?.status;
                return deferredIds.has(depId) || st === "failed" || st === "skipped";
              }),
            );
          if (parentDeferred || anyGroupDeferred) {
            deferredIds.add(n.id);
            nextRemaining.push(n);
            continue;
          }
          // Preserve the cross-relation evidence barrier inside the wave before committing dependent nodes.
          const depKinds = new Set<string>();
          for (const depId of n.dependsOn) {
            const dep = nodeMap.get(depId);
            if (dep) depKinds.add(dep.kind);
          }
          if (hasReadyCrossRelation(depKinds)) await flushReadyCrossRelations();
          const failedRel = findFailedCrossRelation(depKinds);
          if (failedRel) {
            setNode(n.id, {
              status: "skipped",
              skipReason: "dependency_unavailable",
              error: failedRel.message,
            });
            emitter.log(
              "warn",
              p.id,
              "log-relation-skipped",
              `Skipped ${n.title}: required relation ${failedRel.relationType} (${failedRel.fromKind} -> ${failedRel.toKind}) failed: ${failedRel.message}`,
              n.id,
            );
            continue;
          }
          const alts = (n.dependsOnAny ?? []).map((group) => group.map((id) => nodeMap.get(id)));
          const altCheck = checkAlternativeRelations(alts, depKinds);
          if (altCheck.flush) {
            await flushReadyCrossRelations();
          }
          const altCheckAfterFlush = altCheck.flush ? checkAlternativeRelations(alts, depKinds) : altCheck;
          if (altCheckAfterFlush.error) {
            setNode(n.id, { status: "skipped", skipReason: "dependency_unavailable", error: altCheckAfterFlush.error });
            continue;
          }
          if (hasPendingCrossRelation(depKinds) || !altCheckAfterFlush.ready) {
            deferredIds.add(n.id);
            nextRemaining.push(n);
            continue;
          }
          const kindList = n.kind !== "*" ? [n.kind] : expandedKinds;
          const isExplicitlyCompleted =
            n.kind === "*"
              ? hasExplicitCompletedKinds && completedKindSet.has("*")
              : completedKindSet.has(n.kind) && (!isPartial || hasExplicitCompletedKinds);
          if (splitMode && !isExplicitlyCompleted) {
            // Defer incomplete kind to the next session, while committing any valid entity intents already emitted.
            const hasPartialEntityData = n.kind === "*" ? batch.intents.length > 0 : entityIntentKinds.has(n.kind);
            if (hasPartialEntityData) {
              const split = splitBatchForKinds(
                batch,
                kindList,
                plannedKinds,
                Boolean(rt.prepareStatement),
                Boolean(rt.prepareStatement),
              );
              if (split.crossRelations.length > 0) onCrossRelations(p, batch.commitSha, split.crossRelations);
              const res = await commitAiBatch(writeState, `${runId}:${n.id}`, split.batch);
              FP.recordExecResult(acc, res, reports, problems, s.signal.aborted);
              if (res.outcome === "committed" && !res.report.error && (res.report.nodes > 0 || res.report.edges > 0)) {
                anyCommittedInSession = true;
              }
            }
            deferredIds.add(n.id);
            nextRemaining.push(n);
            continue;
          }
          const split = splitBatchForKinds(batch, kindList, plannedKinds, splitMode, Boolean(rt.prepareStatement));
          if (split.crossRelations.length > 0) onCrossRelations(p, batch.commitSha, split.crossRelations);
          const res = await commitAiBatch(writeState, `${runId}:${n.id}`, split.batch);
          FP.recordExecResult(acc, res, reports, problems, s.signal.aborted);
          const status = finishNodeState(n.id, p, res);
          if (status === "done") {
            completedKinds.push(n.kind);
            anyClosedInSession = true;
          }
          if (res.outcome === "committed" && !res.report.error && (res.report.nodes > 0 || res.report.edges > 0)) {
            anyCommittedInSession = true;
          }
        }

        if (anyClosedInSession) consecutiveBoundaryAborts = 0;

        const elapsedMs = Date.now() - waveStartedAt;
        const decision = evaluateSessionRotation({
          contextWindow: sessionContextWindow,
          elapsedMs,
          timeoutMs,
          turnsUsed: sessionTurns,
          maxTurns: effectiveSessionMaxTurns,
          tokenBudgetExceeded,
          hasHandoffNote: Boolean(batch.handoff),
          isPartial,
          hasRemaining: nextRemaining.length > 0,
        });
        const effectiveStopReason = boundaryReason ?? decision.stopReason;
        const shouldRotate = Boolean(effectiveStopReason && nextRemaining.length > 0);

        if (decision.warn70 && !shouldRotate && !warned70Live) {
          const pct =
            decision.contextRatio !== undefined ? `${String(Math.round(decision.contextRatio * 100))}%` : "70%+";
          emitter.log(
            "warn",
            p.id,
            "log-context-warning",
            `Context window reached ${pct} (context_warn_70); flush/submit current results before 80% stop`,
          );
        }

        const canContinueBudget =
          (maxTokens === undefined || maxTokens - budgetPool.spentTokens - budgetPool.reservedTokens > 0) &&
          (maxTurns === undefined || maxTurns - budgetPool.spentTurns - budgetPool.reservedTurns > 0);

        const madeProgress = anyClosedInSession || anyCommittedInSession;
        if (shouldRotate && effectiveStopReason && madeProgress && canContinueBudget && !s.signal.aborted) {
          const remainingKinds = nextRemaining.map((n) => n.kind);
          const saved = await persistHandoff(effectiveStopReason, remainingKinds, {
            modelNote: batch.handoff,
            contextRatio: decision.contextRatio,
            commitSha: batch.commitSha,
            sessionTokens,
          });
          const where = saved ? "saved handoff to graph" : "handoff kept in run memory (graph write unavailable)";
          emitter.log(
            "info",
            p.id,
            "log-session-rotated",
            `Session ${String(sessionNumber)} rotated (${effectiveStopReason}); ${where} for ${String(remainingKinds.length)} remaining kinds`,
          );
          remaining = nextRemaining;
          continue;
        }

        // If nodes remain without rotation (no progress, budget exhausted, or run aborted), never close them as done with empty batches.
        if (nextRemaining.length > 0) {
          const remainingKinds = nextRemaining.map((n) => n.kind);
          const reason: F.FillHandoffReason =
            effectiveStopReason ?? (tokenBudgetExceeded ? "token_budget_exceeded" : "partial");
          const saved = await persistHandoff(reason, remainingKinds, {
            modelNote: batch.handoff,
            contextRatio: decision.contextRatio,
            commitSha: batch.commitSha,
            sessionTokens,
          });
          const where = saved ? "saved handoff to graph" : "handoff kept in run memory (graph write unavailable)";
          const stopMsg = !madeProgress
            ? `Session made no progress before handoff (${reason}); cannot continue without looping`
            : `Session stopped with unfinished kinds (${reason})`;
          emitter.log("warn", p.id, "log-session-stopped", `${stopMsg}; ${where}`, nextRemaining[0]?.id);
          for (const n of nextRemaining) {
            const res = FP.failProducerResult(p, `${runId}:${n.id}`, stopMsg, s.signal.aborted);
            FP.recordExecResult(acc, res, reports, problems, s.signal.aborted);
            finishNodeState(n.id, p, res);
          }
        } else if ((contextLimit80 || boundaryReason === "context_limit_80") && !s.signal.aborted) {
          await persistHandoff("context_limit_80", [], {
            modelNote: batch.handoff,
            contextRatio: decision.contextRatio,
            commitSha: batch.commitSha,
            sessionTokens,
          });
        }
        break;
      }
    } finally {
      pendingReservationProducers.delete(producerId);
    }
  };
  const runNode = async (id: string) => {
    const n = nodeMap.get(id)!;
    setNode(id, { status: "running" });
    emitter.log("info", n.pluginId, "log-started", `Started ${n.title}`, id);
    const res = await launchNode(n);
    finishNodeState(id, producerById.get(n.pluginId)!, res);
  };

  const checkAlternativeRelations = (
    alternatives: readonly (readonly (F.FillPlanNode | undefined)[])[],
    depKinds: ReadonlySet<string>,
    treatAsDone?: ReadonlySet<string>,
  ) => {
    if (!alternatives.length) return { ready: true };
    let viable = false;
    let flush = false;
    let error: string | undefined;
    let notDoneKinds: Set<string> | undefined;
    for (const kinds of alternativeKindSets(alternatives, depKinds, treatAsDone)) {
      const failed = findFailedCrossRelation(kinds);
      if (failed) {
        error ??= failed.message;
        continue;
      }
      viable = true;
      if (!hasPendingCrossRelation(kinds)) return { ready: true };
      notDoneKinds ??= getNotDoneKinds();
      flush ||= hasReadyCrossRelation(kinds, notDoneKinds);
    }
    return { ready: false, flush, error: viable ? undefined : exhaustedRelationError(alternatives, error) };
  };
  while (true) {
    if (emitter.failed()) {
      runAc.abort(new Error("Progress log write failed"));
      break;
    }
    let progressed = false;
    let blockedByReadyRelation = false;
    let notDoneKinds: Set<string> | undefined;
    for (const n of nodeMap.values()) {
      if (done(n.status) || n.status === "running") continue;
      if (s.signal.aborted) {
        setNode(n.id, { status: "skipped", skipReason: "cancelled" });
        progressed = true;
        continue;
      }
      const depNodes = n.dependsOn.map((d) => nodeMap.get(d));
      const depStates = depNodes.map((dn) => dn?.status ?? "skipped");
      const alternatives = (n.dependsOnAny ?? []).map((group) => group.map((id) => nodeMap.get(id)));
      if (
        depStates.some((st) => st === "failed" || st === "skipped") ||
        alternatives.some((group) =>
          group.every((candidate) => !candidate || candidate.status === "failed" || candidate.status === "skipped"),
        )
      ) {
        setNode(n.id, { status: "skipped", skipReason: "dependency_unavailable" });
        progressed = true;
        continue;
      }
      if (!depStates.every((st) => st === "done")) continue;
      const depKinds = new Set<string>();
      for (const dn of depNodes) {
        if (dn) depKinds.add(dn.kind);
      }
      const failedRel = findFailedCrossRelation(depKinds);
      if (failedRel) {
        setNode(n.id, {
          status: "skipped",
          skipReason: "dependency_unavailable",
          error: failedRel.message,
        });
        emitter.log(
          "warn",
          n.pluginId,
          "log-relation-skipped",
          `Skipped ${n.title}: required relation ${failedRel.relationType} (${failedRel.fromKind} -> ${failedRel.toKind}) failed: ${failedRel.message}`,
          n.id,
        );
        progressed = true;
        continue;
      }
      if (hasPendingCrossRelation(depKinds)) {
        if (!blockedByReadyRelation) {
          notDoneKinds ??= getNotDoneKinds();
          if (hasReadyCrossRelation(depKinds, notDoneKinds)) blockedByReadyRelation = true;
        }
        continue;
      }
      const parentRelations = checkAlternativeRelations(alternatives, depKinds);
      if (parentRelations.flush) blockedByReadyRelation = true;
      if (parentRelations.error) {
        setNode(n.id, { status: "skipped", skipReason: "dependency_unavailable", error: parentRelations.error });
        progressed = true;
      }
      if (!parentRelations.ready) continue;
      if (n.status === "waiting") {
        setNode(n.id, { status: "pending" });
        progressed = true;
      }
      if (nodeMap.get(n.id)!.status === "pending" && inFlight.size < maxConcurrency) {
        if (n.requiresAi) {
          const isWaveNodeBlocked = (wn: F.FillPlanNode, candidates: ReadonlyMap<string, F.FillPlanNode>) => {
            const wnDepKinds = new Set<string>();
            for (const depId of wn.dependsOn) {
              const dep = nodeMap.get(depId);
              if (dep) wnDepKinds.add(dep.kind);
            }
            if (findFailedCrossRelation(wnDepKinds) || hasPendingCrossRelation(wnDepKinds)) return true;
            const wnAlts = (wn.dependsOnAny ?? []).map((group) => group.map((id) => nodeMap.get(id)));
            return !checkAlternativeRelations(wnAlts, wnDepKinds, new Set(candidates.keys())).ready;
          };
          const wave = collectAiWave(nodeMap, n.pluginId, done, isWaveNodeBlocked);
          const waveNodes = wave.length > 0 ? wave : [n];
          // Synchronously reserve every node in the wave and track pending budget share before runAiWave awaits loadFrontierHandoff.
          pendingReservationProducers.add(n.pluginId);
          for (const wn of waveNodes) {
            setNode(wn.id, { status: "running" });
          }
          const p = runAiWave(n.pluginId, waveNodes).finally(() => inFlight.delete(p));
          inFlight.add(p);
          progressed = true;
          continue;
        }
        const p = runNode(n.id).finally(() => inFlight.delete(p));
        inFlight.add(p);
        progressed = true;
      }
    }
    if (blockedByReadyRelation && inFlight.size < maxConcurrency) {
      await flushReadyCrossRelations();
      continue;
    }
    if (inFlight.size > 0) {
      await Promise.race(inFlight);
      continue;
    }
    if (!progressed) {
      if (hasReadyCrossRelation()) {
        await flushReadyCrossRelations();
        continue;
      }
      break;
    }
  }
  if (inFlight.size > 0) await Promise.allSettled([...inFlight]);
  await flushReadyCrossRelations();
  await emitter.flush();
  const outcome = FP.resolveFillOutcome(acc.unknown, acc.nodes + acc.edges, acc.cancelled);
  const finalNodes = Object.freeze([...nodeMap.values()]);
  const hasFailed = finalNodes.some((n) => n.status === "failed");
  const hasDone = finalNodes.some((n) => n.status === "done");
  const hasSkipped = finalNodes.some((n) => n.status === "skipped");
  const baseStatus = fillReportStatus(reports, outcome);
  const status: F.FillRunReport["status"] =
    outcome === "rolled_back"
      ? "cancelled"
      : outcome === "unknown"
        ? "partial"
        : hasFailed && !hasDone && acc.nodes + acc.edges === 0
          ? "failed"
          : hasSkipped || hasFailed
            ? "partial"
            : baseStatus;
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
const REPORT_CACHE_LIMIT = 100;
const reportKey = (graphId: string, runId: string) => JSON.stringify([graphId, runId]);
function rememberReport(
  reports: Map<string, F.FillRunReport>,
  graphId: string,
  runId: string,
  report: F.FillRunReport,
) {
  const key = reportKey(graphId, runId);
  reports.delete(key);
  reports.set(key, report);
  if (reports.size <= REPORT_CACHE_LIMIT) return;
  const oldest = reports.keys().next().value;
  if (oldest !== undefined) reports.delete(oldest);
}
function fillStatus(
  state: { running: number; runs: number; lastRun?: F.FillRunReport } | undefined,
  report: F.FillRunReport | undefined,
  runId: string | undefined,
): F.FillStatus {
  const counters = { running: Boolean(state?.running), runs: state?.runs ?? 0 };
  if (runId !== undefined) return Object.freeze(report ? { ...counters, report } : counters);
  return Object.freeze(state?.lastRun ? { ...counters, lastRun: state.lastRun } : counters);
}
export function createFillService(rt: FillRt) {
  const reports = new Map<string, F.FillRunReport>();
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
      rememberReport(reports, input.scope.graphId, id, rep);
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
      requiredOwners?: Readonly<Record<string, string | readonly string[]>>,
      assignments?: Readonly<Record<string, string>>,
    ) => FP.buildPlan(ordered(workspaceId), active(), ids, kinds, requiredOwners, Boolean(rt.ai), assignments),
    planAsync: async (
      ids?: readonly string[],
      workspaceId?: string,
      kinds?: readonly string[],
      source?: F.FillSource,
      signal: AbortSignal = rt.lifecycle,
      inv?: Operations["invoke"],
      assignments?: Readonly<Record<string, string>>,
    ) => {
      const s = mkState(rt, AbortSignal.any([rt.lifecycle, signal]), undefined, inv);
      return (await preparePlan(rt, s, workspaceId, ids, kinds, source, assignments)).plan;
    },
    run: (i: F.FillRunInput, s: AbortSignal) => runP(i, s),
    runWithPrincipal: runP,
    status: (gid: string, runId?: string): F.FillStatus =>
      fillStatus(states.get(gid), runId === undefined ? undefined : reports.get(reportKey(gid, runId)), runId),
  };
}
