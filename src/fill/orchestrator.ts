import { AttemptStaleError, fencedAttemptStart } from '../graph/operation-host.js';
import { RUN_JOB_HEARTBEAT_SECONDS, UNIT_JOB_ATTEMPT_SECONDS } from './queue-limits.js';
/** Queue-driven fill scheduling. Accepted graph operations commit immediately; terminal receipts settle claims. */
import { DEFAULT_SPLIT_BOUNDS } from './stage.js';
import type {StageContext,StageExecutionResult,StageGraphReader,ResolvedStageConfiguration,DeferredOperationRef,ReplayDeferredResult} from './stage.js';
import { addressedCheckId, addressedCheckProducer } from '../model/fill-addressed-check.js';
import { canonicalJson, canonicalJsonDigest } from '../model/canonical.js';
import { errorText } from '../model/error-text.js';
import { producerSucceeded, producerClean, type ProducerOutcomeDraft } from './producer-outcomes.js';
import { PLUGIN_TURN_STAGE_ID } from './stages/plugin-turn-declaration.js';
import { failedUnitSkipCause, missingParentReason, producerBlockReason } from './wait-cause.js';
import { ClosureRefusal, PERMANENT_CLOSURE_REFUSALS } from '../plugin/closure-refusal.js';
import { ContractRefusal } from '../plugin/results.js';
import { activeParentExistsIn } from '../graph/plugin-turns.js';
import { readProducerOutcomes, readProducerOutcomesIn } from '../graph/producer-outcomes.js';
import type { SqlExecutor } from '../sql-driver.js';
import { byCodePoint } from '../model/order.js';
import { annotateSpan, withSpan } from '../obs/trace.js';
import type { FillControl } from '../product/fill-runtime.js';
import { hashFillInputs } from '../product/fill-runtime.js';
import { here, raise, withLocation } from './fsm-core.js';
import { GraphReadRefusal, answerMembership, recordedReadText } from './read-record.js';
import { SnapshotError } from '../plugin/repository-snapshot.js';
import { FINAL_RUN_STATES, isFinalRunState, isFinalUnitState, runPhaseOf, type UnitAdvanceEvent, type UnitChildOutcome, type UnitFailedChildPolicy, type UnitRetryCause, type UnitState } from './fsm.js';
import { UnitBoundStop } from './unit-bound.js';
import {
  writeOrchestration, snapshotTransaction,
  type OrchestratorDatabase,
  appendProgress, recordInheritedUnitIn, recordInheritedUnitsBatchIn, recordRunBaselineIn, readSealedChildrenIn,
  appendProgressIn, appendProgressBatchIn, recordUnitReadBatchIn, unitPlanIn, type FillProgressEvent,
  readConfirmedRoots, recordConfirmedRootsIn, readDeferredSettlement, readDeferredSettlementsIn, readPublishedSettlements, deferredSettlementKey, type DeferredSettlement, type ConfirmedRoot,
  appendProgresses,
  clearRunControl,
  readRunConfiguration,
  readRunPlans,
  readRunPlansIn,
  readRunPublicationCount,
  readRunPlanningSnapshot,
  readSealedChildren,
  readSplitParents,
  readUnitPlan,
  readUnitPlans,
  readUnitReads, readUnitReadsIn,
  recordUnitReads,
  recordRunConfigurationIn, recordRunStagePlannedIn,
  recordRunBoundsIn, readRunBounds, readRunBoundsIn, type RunBounds,
  recordUnitPlanIn, recordAddressedCheckIn,
  readRunPauseSettingIn, recordRunPauseSettingIn, clearRunControlIn,
  sealSplitIn,
  writeFillEndIfAbsent,
  type ProgressKind,
  type RunSnapshot,
  type UnitPlanRecord,
} from '../graph/fill-orchestration.js';
import {
  deriveStageGraph,
  snapshotStageConfigurations,
  type DerivedStageGraph,
  type StageGraphRead,
  type StarvationPath,
} from './registry.js';
import type { StageRegistry } from './registry.js';
import {
  advanceChainIn, openChainIn, createRunIn, readChainRecordIn,
  advanceRun, advanceRunIn, readRunIn, replaceStaleGenerationIn, retryGenerationIn,
  advanceUnitIn,
  createUnitIn,
  readRun,
  readRunStateSnapshot, readRunStatusSnapshot,
  type RunStateSnapshot,
  readRunUnits,
  readRunUnitsIn,
  readRunInheritedUnitsIn,
  readRunBaselineIdIn,
  readUnitsNamedIn,
  lockFillScope, lockRunSnapshotIn,
  readUnit,
  readUnitIn,
  readUnitGenerationIn,
  readProductUnits,
  readAffectedProductUnits,
  readGraphDeltaSince,
  readLatestPriorRun,
  readRunStartSequence,
  readStoreStamp,
  storeStampIn,
  hasGraphMutationSinceRunIn,
  RETRYABLE_UNIT_STATES,
  type ChainRecord,
  type RunRecord,
  type UnitRecord,
} from '../graph/fill-state.js';
import type { RunEvidence } from './fsm.js';
import type { QueueService, ClaimedJob } from './queue.js';
import type { OuterTransaction as QueueTransaction } from '../history-types.js';
import type { FillStageConfigurationRead } from '../product/manifest/fill-config.js';
import type { FillStage, FillUnitScheduling, StagePlan } from './stage.js';

// ---------------------------------------------------------------------------------------------
// The seams a caller passes
// ---------------------------------------------------------------------------------------------

/** The site this module's refusals name. */
const WHERE = 'src/fill/orchestrator.ts';

/** One unit, as everything outside the database names it. */
export interface UnitRef {
  /** The stage's own unit id, the vocabulary the stage's plan and its `execute` use. */
  readonly stageUnitId: string;
  readonly stageId: string;
  /** The unit's id in the store: the stage's id and its own, so two stages never share one. */
  readonly unitId: string;
  /** What the unit covers, in the graph's own terms. */
  readonly scope: string;
  readonly generation: number;
}

/** The pinned graph one unit reads through: never a file, never an agent, always the snapshot. */
export interface UnitGraphReader {
  query(text: string): Promise<readonly unknown[]>;
}

/** The human-edit guard decision 0027 keeps from the landed runtime: a stage's output that a person edited is never overwritten. */
export interface HumanEditGuard {
  /** Whether a stage's published units may be committed: `conflict` means a person's edit stands and the work waits. */
  check(input: { readonly stageId: string; readonly units: readonly UnitRecord[]; readonly at: number }): Promise<'clean' | 'conflict'> | 'clean' | 'conflict';
}

/** What a stage's progress sink hears: the durable event, once it is committed. */
export interface ProgressSink {
  (event: { readonly runId: string; readonly seq: number; readonly at: number; readonly stage: string; readonly unitId: string; readonly generation: number | null; readonly kind: string; readonly summary: string }): void | Promise<void>;
}

/** How the orchestrator asks whether the person paused or stopped the run (fill-runtime's control file, kept). */
export interface RunControlReader {
  (runId: string, driveHasClaim?: boolean): Promise<FillControl | undefined>;
}

/** The most work one run may hold admitted, and what a retry, a lease, a split and a failed child may take. */
export interface OrchestratorLimits {
  /** Active queue claim lifetime; pg-boss owns expiry and retry authority. */
  readonly attemptSeconds:number;
  /** Liveness bound; the attempt touches its claim every third of this interval. */
  readonly heartbeatSeconds: number;
  /** The most units of one run that may stand admitted at once, every stage together. */
  readonly maxInFlight: number;
  /** How many attempts one generation may spend before it fails. */
  readonly retries: number;
  /**
   * The most units one run plans, every stage together; absent, the run plans whatever its stages name. A plan that stops
   * at this bound records what it left out and the run ends `completed_partial`, never as a smaller success
   * (madarch-huq3.2).
   */
  readonly maxUnits?: number;
  /** How long a retry waits before it may run again. */
  readonly retryDelayMs: number;
  /**
   * How long a unit waits for one point of ageing: a unit that has waited this
   * many milliseconds stands one place higher in the admission order, so no unit
   * is starved by a stream of more important ones.
   */
  readonly ageingStepMs: number;
  /** How deep splits may nest: a child of a split at this depth is refused. */
  readonly maxSplitDepth: number;
  /** How many children one split may seal. */
  readonly maxSplitChildren: number;
  /** The most estimated work (tokens) the children of one split may add up to. */
  readonly maxSplitWork: number;
  /** What a waiting parent does with a child that ended failed (decision 0027's three policies). */
  readonly failedChildPolicy: UnitFailedChildPolicy;
}

/** The limits a run holds when its caller names none: small, explicit and reproducible. */
export const DEFAULT_ORCHESTRATOR_LIMITS: OrchestratorLimits = {
  attemptSeconds: UNIT_JOB_ATTEMPT_SECONDS,
  heartbeatSeconds: RUN_JOB_HEARTBEAT_SECONDS,
  maxInFlight: 4,
  retries: 2,
  retryDelayMs: 5_000,
  ageingStepMs: 60_000,
  maxSplitDepth: DEFAULT_SPLIT_BOUNDS.depth,
  maxSplitChildren: DEFAULT_SPLIT_BOUNDS.fanout,
  maxSplitWork: 200_000,
  failedChildPolicy: 'propagate',
};

/** Everything the orchestrator is given once, when it is created. */
export interface UnitOperationOpening { readonly unit:UnitRecord; readonly plan:UnitPlanRecord; readonly job:ClaimedJob; readonly queue:QueueService; }
export interface UnitOperations { setRunState?(runId:string,state:'running'|'paused'|'completed_partial'|'cancelled',transaction?:OwnerTransaction):Promise<void>; open(request:UnitOperationOpening):Promise<{host:import('../graph/operation-host.js').OperationHost;sourceUid:string;unitUid:string}>;
  /**
   * Replays one atomic group an earlier unit's receipt recorded deferred, on the strength of the active
   * attempt of `request`'s unit — the run's finalizing barrier. The caller hands over only the reference:
   * the body, its preconditions and the producer's capability are read from the original receipt under the
   * writer's lock, never supplied here. Absent where the host wired no such seam.
   */
  replayDeferredOperation?(request:UnitOperationOpening,ref:DeferredOperationRef):Promise<ReplayDeferredResult>;
  /**
   * The deferred groups `request`'s unit still has to replay: the groups the generations it waits for — and the
   * sealed descendants of them — confirmed in a clean completion, that no replay under this unit closed yet. The
   * reader writes nothing, and reads only the run's own generations. Absent where the host wired no such seam.
   */
  openDeferred?(request:UnitOperationOpening):Promise<readonly import('../graph/fill-orchestration.js').OpenDeferredGroup[]>; }
export interface OrchestratorOptions {
  readonly operations:UnitOperations;
  /** The process's one database owner (madarch-tzte.19.1). Never opened, never closed here. */
  readonly database: OrchestratorDatabase;
  /** The declared stages (madarch-tzte.19.3). */
  readonly registry: StageRegistry;
  /** The durable queue (madarch-tzte.19.2). Declared by the host before the first enqueue. */
  readonly queue: QueueService;
  /** The queue's name, from the host: one queue carries one run's units. */
  readonly queueName: string;
  /** The product this orchestrator fills: the chain's key and the units' product. */
  readonly product: string;
  /** The product's resolved fill configuration, read fresh when a run plans and when it admits. */
  readonly configuration: () => Promise<FillStageConfigurationRead | undefined> | FillStageConfigurationRead | undefined;
  /** The pinned product snapshot the run stands on (fill-runtime's own shape). */
  readonly snapshot: () => Promise<RunSnapshot> | RunSnapshot;
  /**
   * A unit's tracked reads, as the pinned graph answers them. Given a transaction
   * of the owner, the reads go through it: the process's owner refuses a second
   * transaction on the same connection, so a read the publication rechecks inside
   * its own transaction is made there.
   */
  readonly graph: (ref: UnitRef, transaction?: SqlExecutor) => Promise<UnitGraphReader> | UnitGraphReader;
  /**
   * The named inputs a unit's facts stand on, hashed with fill-runtime's own
   * hashing: the graph's files, the registry, the upstream outputs. The digest
   * of the hashes is the generation's inputs digest, and a unit whose inputs
   * moved goes stale against it.
   */
  readonly inputs: (ref: UnitRef) => Promise<Readonly<Record<string, string | Uint8Array>>> | Readonly<Record<string, string | Uint8Array>>;
  /** Where a published fact set lands. */
  /** Supplies recorded time; the real clock unless a test passes its own. */
  readonly clock?: () => number;
  /** Whether the person paused or stopped the run (fill-runtime's control file, kept). */
  readonly control?: RunControlReader;
  /** The human-edit guard a stage's completion passes through, when the host has one. */
  readonly guard?: HumanEditGuard;
  /**
   * One pinned repository for a static unit, as its path-scoped answers
   * (decision 0033, "Capability boundaries"). A stage that declares no static
   * reading is handed none; a static stage is handed the repository the unit's
   * scope names. The source is the host's, so the run never reaches a checkout
   * itself and a stage never receives a tree reader.
   */
  /**
   * The graph a static unit reads through (decision 0033): bounded by key, by
   * global name and by one neighbourhood, never a whole table. The host owns
   * the store; a stage is handed the reader and nothing wider.
   */
  /** Every durable progress event, once it is committed. */
  readonly sink?: ProgressSink;
  /** Where the orchestrator's own lines go; nothing by default. */
  readonly log?: (line: string) => void;
  readonly limits?: Partial<OrchestratorLimits>;
}

/** The orchestrator, with every seam resolved. */
export interface FillOrchestrator {
  readonly operations:UnitOperations;
  readonly database: OrchestratorDatabase;
  readonly registry: StageRegistry;
  readonly queue: QueueService;
  readonly queueName: string;
  readonly product: string;
  readonly limits: OrchestratorLimits;
  readonly clock: () => number;
  readonly configuration: () => Promise<FillStageConfigurationRead | undefined>;
  readonly snapshot: () => Promise<RunSnapshot>;
  readonly graph: (ref: UnitRef, transaction?: SqlExecutor) => Promise<UnitGraphReader>;
  readonly inputs: (ref: UnitRef) => Promise<Readonly<Record<string, string | Uint8Array>>>;
  readonly control: RunControlReader;
  readonly guard: HumanEditGuard | undefined;
  readonly sink: ProgressSink | undefined;
  readonly log: (line: string) => void;
  /**
   * The sessions an in-flight unit is running, by unit id and generation: a
   * cancellation revokes their authority (the run machine's `revoke-run-authority`
   * effect) by aborting them here. The orchestrator registers one per attempt and
   * removes it when the attempt ends.
   */
  readonly authority: Map<string, AbortController>;
  /** The production heartbeat of the run this orchestrator drives. */
  readonly heartbeat: { timer: ReturnType<typeof setInterval> | undefined; runId: string | null; ownerToken: string | null };
}

/** Builds the orchestrator, resolving every seam and the limits. */
export function createOrchestrator(options: OrchestratorOptions): FillOrchestrator {
  if (options.product.trim() === '') raise('the orchestrator needs the product it fills');
  if (options.queueName.trim() === '') raise('the orchestrator needs the name of the queue its units wait in');
  const limits = { ...DEFAULT_ORCHESTRATOR_LIMITS, ...options.limits };
  if (limits.maxInFlight < 1) raise(`the orchestrator's maxInFlight is ${limits.maxInFlight}: a run admits at least one unit at a time`);
  if (limits.maxSplitDepth < 0) raise('the orchestrator\'s maxSplitDepth is negative');
  if (limits.maxSplitChildren < 1) raise('the orchestrator\'s maxSplitChildren is below one: a split seals at least one child');
  return {
    database: options.database,
    registry: options.registry,
    queue: options.queue,
    queueName: options.queueName,
    product: options.product,
    limits,
    clock: options.clock ?? (() => Date.now()),
    configuration: async () => await options.configuration(),
    snapshot: async () => await options.snapshot(),
    graph: async (ref, transaction) => await options.graph(ref, transaction),
    inputs: async (ref) => await options.inputs(ref),
    control: options.control ?? (async () => undefined),
    guard: options.guard,
    operations: options.operations,
    sink: options.sink,
    log: options.log ?? (() => undefined),
    authority: new Map(),
    heartbeat: { timer: undefined, runId: null, ownerToken: null },
  };
}

/** The key one attempt's authority is registered under. */
const authorityKey = (unitId: string, generation: number): string => `${unitId}/${generation}`;

/** The store's unit id for one stage's own unit id: no run id is ever part of it (decision 0026). */
export function unitIdFor(stageId: string, stageUnitId: string): string {
  return `${stageId}/${stageUnitId}`;
}

/**
 * A unit's place in the admission order, as decision 0027 fixes it: the earlier
 * stage first (the fill goes from the general to the particular, and the stage
 * graph is that order), then the stage's own plan order with the unit's ageing
 * subtracted — the plan names its units most important first, which is the
 * PageRank-like importance — and the unit id in code point order to break every
 * tie. `.5 A unit that waits climbs one place per `ageingStepMs` it waited.
 */
export function admissionOrder(
  units: readonly { readonly unitId: string; readonly stagePosition: number; readonly planPosition: number; readonly plannedAt: number }[],
  options: { readonly at: number; readonly ageingStepMs: number },
): readonly { readonly unitId: string; readonly order: number }[] {
  const aged = units.map((unit) => {
    const waited = Math.max(0, options.at - unit.plannedAt);
    const steps = options.ageingStepMs <= 0 ? 0 : Math.floor(waited / options.ageingStepMs);
    return { unitId: unit.unitId, stagePosition: unit.stagePosition, order: unit.planPosition - steps };
  });
  return aged
    .sort((left, right) => left.stagePosition - right.stagePosition || left.order - right.order || byCodePoint(left.unitId, right.unitId))
    .map((unit) => ({ unitId: unit.unitId, order: unit.order }));
}


// ---------------------------------------------------------------------------------------------
// Shared pieces: events, the derived graph, one unit's reference
// ---------------------------------------------------------------------------------------------

/** Appends one durable progress event and hands it to the sink, in that order. */
async function emit(
  orchestrator: Pick<FillOrchestrator, 'database' | 'sink'>,
  event: { readonly runId: string; readonly at: number; readonly stage: string; readonly unitId: string; readonly generation: number | null; readonly kind: ProgressKind; readonly summary: string },
): Promise<void> {
  const stored = await appendProgress(orchestrator.database, {
    runId: event.runId,
    at: event.at,
    stage: event.stage,
    unitId: event.unitId,
    generation: event.generation,
    kind: event.kind,
    summary: event.summary,
  });
  if (orchestrator.sink !== undefined) await orchestrator.sink(stored);
}

type ProgressDraft = Omit<FillProgressEvent, 'seq'>;

/** Commit the transition and its event before notifying the observer. */
async function advanceUnitWithProgress(
  orchestrator: Pick<FillOrchestrator, 'database' | 'sink'>,
  options: Parameters<typeof advanceUnitIn>[1],
  event: ProgressDraft,
  effect?: (tx: OwnerTransaction) => Promise<unknown>,
) {
  let stored: FillProgressEvent | undefined;
  const step = await writeOrchestration(orchestrator.database, async tx => {
    const step = await advanceUnitIn(tx, options);
    if (step.ok) {
      await effect?.(tx);
      stored = await appendProgressIn(tx, event);
    }
    return step;
  });
  if (stored !== undefined) await orchestrator.sink?.(stored);
  return step;
}

async function advanceRunWithProgress(
  orchestrator: Pick<FillOrchestrator, 'database' | 'sink'>,
  options: Parameters<typeof advanceRunIn>[1],
  event: ProgressDraft,
) {
  let stored: FillProgressEvent | undefined;
  const step = await writeOrchestration(orchestrator.database, async tx => {
    await lockFillScope(tx, options.runId);
    const step = await advanceRunIn(tx, options);
    stored = await appendProgressIn(tx, step.ok ? event : {
      ...event, kind: 'run-refused', summary: `the run's ${options.event.type} was refused: ${step.refusal.reason}`,
    });
    return step;
  });
  if (stored !== undefined) await orchestrator.sink?.(stored);
  return step;
}

/** One transaction of the process's owner, as the owner hands it to its work. */
type OwnerTransaction = Parameters<Parameters<OrchestratorDatabase['transaction']>[1]>[0];

/**
 * Runs one transaction of the database owner that the orchestrator opens itself —
 * an admission, a publication, a split — naming the operation and the tables it
 * touched when the database failed. The store wraps its own operations this way;
 * a step these three take must name its file, its line and what it was doing
 * too. The site is taken by the caller (`here()`), so the message names the
 * operation's own line and not this helper's.
 */
async function ownTransaction<R>(
  site: string,
  orchestrator: FillOrchestrator,
  operation: string,
  tables: readonly string[],
  work: (transaction: OwnerTransaction) => Promise<R>,
): Promise<R> {
  return await withLocation(site, operation, tables, async () => await writeOrchestration(orchestrator.database, work));
}

/**
 * The graph the run plans and admits against, with the check that the run's own
 * recorded configuration still stands: a product whose `fill.stages` changed
 * mid-run is refused rather than served a configuration it never agreed to.
 */
async function currentGraph(orchestrator: FillOrchestrator, runId: string): Promise<DerivedStageGraph> {
  const read: StageGraphRead = deriveStageGraph(orchestrator.registry, await orchestrator.configuration());
  if (!read.ok) {
    const faults = [
      ...read.config.map((error) => `${error.file}:${error.line}: ${error.path}: ${error.message}`),
      ...read.problems.map((problem) => `${problem.stage}${problem.file === undefined ? '' : ` (${problem.file}:${problem.line ?? 1})`} ${problem.path}: ${problem.message}`),
      ...read.cycles.map((cycle) => `stage cycle ${cycle.join(' → ')}`),
      ...read.starvation.map((path) => `starved ${path.path}`),
    ];
    raise(`the fill's stage graph does not read for run ${runId}: ${faults.join('; ')}`);
  }
  const recorded = await readRunConfiguration(orchestrator.database, runId);
  const digest = snapshotStageConfigurations(read.graph.stages);
  if (recorded !== null && recorded.digest !== digest) {
    raise(`the product's fill configuration changed during run ${runId}: it planned with ${recorded.digest} and now resolves ${digest}`);
  }
  return read.graph;
}

/** The resolved configuration of one stage of the graph. */
function stageConfiguration(graph: DerivedStageGraph, stageId: string): ResolvedStageConfiguration {
  const resolved = graph.stages.find((stage) => stage.id === stageId);
  if (resolved === undefined) raise(`the derived stage graph holds no configuration for stage "${stageId}"`);
  return resolved;
}

/** The registered stage module, raised where the graph names one the registry does not hold. */
function stageOf(orchestrator: PlanningReads, stageId: string): FillStage {
  const stage = orchestrator.registry.get(stageId);
  if (stage === undefined) raise(`the stage graph names stage "${stageId}", which the registry does not hold`);
  return stage;
}

/** One unit's reference, as the seams outside the database name it. */
function unitRef(unit: UnitRecord, plan: UnitPlanRecord): UnitRef {
  return { stageId: unit.stageId, stageUnitId: plan.stageUnitId, unitId: unit.unitId, scope: plan.scope, generation: unit.generation };
}

/**
 * The versions that decide what one stage's units read and answer, beside the versions of the stage
 * module's own code: the stage's `id@version` and whatever it names through `cacheVersions` — the prompt
 * it sends, the answer schema it asks for, the model it drives (decision 0026, "Updates"). They are part
 * of a unit's cache key (0027's `inputsDigest` holds their digest), so a run that resolves another of
 * them replaces the units the last one planned rather than inheriting them.
 */
function stageCacheVersions(stage: FillStage): Readonly<Record<string, string>> {
  return { stage: `${stage.id}@${String(stage.version)}`, ...(stage.cacheVersions?.() ?? {}) };
}

/**
 * The part of a unit's cache key that is known before it runs, and its two halves: the digest of its named
 * inputs and of the versions that decide what it reads and answers. The digest is what the store keeps as the
 * generation's `inputs_digest`, so a run compares what it would plan with what the standing generation was
 * planned under; the halves are kept apart so a run that finds it moved can say which of them moved. The other
 * two parts of 0026's key — its reads with their membership and its spans — are rechecked against the graph and
 * the pins (`generationFresh`).
 */
async function cacheKeyOf(orchestrator: PlanningReads, unit: UnitRecord, plan: UnitPlanRecord): Promise<CacheKeyParts> {
  return await cacheKeyFor(orchestrator, unitRef(unit, plan));
}

/** One unit's cache key's known part, from the reference the run's seams name it by. */
async function cacheKeyFor(orchestrator: PlanningReads, ref: UnitRef): Promise<CacheKeyParts> {
  const named = await orchestrator.inputs(ref);
  const inputs = hashFillInputs(named);
  const versions = stageCacheVersions(stageOf(orchestrator, ref.stageId));
  const execution = named['agent-execution'];
  // Keep the component hash on the plan row for diagnostics. The execution fingerprint enters the key through inputs.
  return {
    digest: canonicalJsonDigest({ inputs, versions }),
    versions: typeof execution === 'string' ? { ...versions, 'agent-execution': execution === '' ? '' : canonicalJsonDigest(execution) } : versions,
  };
}

/** The digest of a unit's named inputs and of the versions that decide what it reads and answers. */
interface CacheKeyParts {
  readonly digest: string;
  readonly versions: Readonly<Record<string, string>>;
}


/**
 * What moved between the versions a generation was planned under and the ones a run resolves now, in the
 * versions' own words: `<key> <was> → <now>` for each that differs, and a key the plan row does not hold named as
 * one the run cannot compare. Empty where they stand as they stood.
 */
function movedVersions(recorded: Readonly<Record<string, string>> | undefined, now: Readonly<Record<string, string>>): readonly string[] {
  if (recorded === undefined) return [];
  const keys = [...new Set([...Object.keys(recorded), ...Object.keys(now)])].sort(byCodePoint);
  return keys.filter((key) => recorded[key] !== now[key]).map((key) => `${key} ${recorded[key] ?? 'none'} → ${now[key] ?? 'none'}`);
}

function movedKeyReason(plan: UnitPlanRecord, key: CacheKeyParts, previousDigest: string): string {
  const executor = key.versions['agent-execution'];
  if (executor !== undefined && executor !== plan.cacheVersions?.['agent-execution']) {
    return plan.cacheVersions?.['agent-execution'] === undefined
      ? 'the previous generation recorded no agent execution fingerprint'
      : 'the agent executor or its revisions changed';
  }
  const versions = movedVersions(plan.cacheVersions, key.versions);
  if (versions.length > 0) return `the versions that decide what it reads and answers moved: ${versions.join(', ')}`;
  return plan.cacheVersions === undefined
    ? `its named inputs moved, or the versions it was planned under are not recorded: ${previousDigest} is now ${key.digest}`
    : `its named inputs moved: ${previousDigest} is now ${key.digest}`;
}

/** Why a generation's cache key moved, or that it did not: decision 0026's four parts, as a run reads them. */
type CacheKeyVerdict =
  | { readonly fresh: true }
  | { readonly fresh: false; readonly cause: string; readonly key: CacheKeyParts };

/**
 * Whether one generation still stands for what a run would plan of it (decision 0026, "Updates"): its
 * named inputs and the versions that decide what it reads and answers hash what they hashed, and every
 * read it recorded answers what it answered — an empty answer that became a non-empty one, and a span
 * whose bytes at the run's own pin changed, included. A generation whose key moved is replaced, never
 * inherited and never overwritten (0027): a published one keeps its publication as its record.
 */
async function generationFresh(
  orchestrator: PlanningReads,
  unit: UnitRecord,
  known?: CacheKeyParts,
  knownPlan?: UnitPlanRecord | null,
): Promise<CacheKeyVerdict> {
  const plan = knownPlan === undefined
    ? await readUnitPlan(orchestrator.database, unit.unitId, unit.generation)
    : knownPlan;
  if (plan === null) {
    // Nothing says what the generation's scope was, so its key cannot be read: it is reported as stale with the
    // digest the run resolves for it, never with the one it stands on — a replacement under an old digest would
    // move again on the next run.
    const resolved = known ?? await cacheKeyFor(orchestrator, { stageId: unit.stageId, stageUnitId: unit.scopeKey, unitId: unit.unitId, scope: unit.scopeKey, generation: unit.generation });
    return { fresh: false, cause: `the generation ${unit.generation} of "${unit.unitId}" holds no plan row, so nothing says what its scope was`, key: resolved };
  }
  // A caller that has just computed this unit's key hands it over: planning compares the generation it would plan
  // with the one standing, and the two are one key.
  const key = known ?? await cacheKeyOf(orchestrator, unit, plan);
  if (key.digest !== unit.inputsDigest) {
    return { fresh: false, cause: movedKeyReason(plan, key, unit.inputsDigest), key };
  }
  const moved = await movedRead(orchestrator, unit, plan);
  if (moved !== null) {
    return { fresh: false, cause: movedReadReason(moved), key };
  }
  return { fresh: true };
}

/**
 * The first read a generation recorded that answers something else now, or null when every read still
 * answers what it answered (empty answers included, and a span's bytes at the run's own pin, `answerMembership`).
 * The read is named, so the generation the sweep replaces says which part of its cache key moved.
 */
async function movedRead(orchestrator: PlanningReads, unit: UnitRecord, plan: UnitPlanRecord, tx?: SqlExecutor): Promise<MovedRead | null> {
  const reads = tx === undefined
    ? await readUnitReads(orchestrator.database, unit.unitId, unit.generation)
    : await readUnitReadsIn(tx, unit.unitId, unit.generation);
  if (reads.length === 0) return null;
  const reader = await orchestrator.graph(unitRef(unit, plan), tx);
  for (const read of reads) {
    // A read is replayed as a recheck replays it (`recordedReadText`): a span a build before this
    // recorded under its commit — the only form there was — is normalized here, so a recheck at the run's
    // own pin answers it instead of refusing the commit it names (madarch-tzte.26.1's round-3 review).
    const answered = await answerNow(reader, recordedReadText(read.query));
    // A read that cannot be answered at all answers nothing that could match: the file a span cited is gone, or
    // shorter than the span's first line, and the generation that read it is stale by that fact alone.
    if (answered.kind === 'unanswered') return { query: read.query, unanswerable: answered.reason };
    if (answerMembership(read.query, answered.rows) !== read.membership) return { query: read.query };
  }
  return null;
}

/** One read a generation recorded that no longer stands: the read, and why it cannot be answered where it cannot. */
interface MovedRead {
  readonly query: string;
  /** The reader's own words, where the read cannot be answered at all rather than answered differently. */
  readonly unanswerable?: string;
}

/** The sentence a moved read is reported by, in the read's own terms. */
function movedReadReason(moved: MovedRead): string {
  return moved.unanswerable === undefined
    ? `a read the generation recorded answers something else now: ${readNamed(moved.query)}`
    : `a read the generation recorded can no longer be answered: ${readNamed(moved.query)} (${moved.unanswerable})`;
}

/**
 * What one recorded read answers now, or why nothing stands there to read any more. A graph that moved under a
 * unit is no defect of the store: a commit that deletes a file an evidence span cited, or shortens it past the
 * span's first line, makes the read unanswerable — `SnapshotError` for a repository, a commit or a file the pin
 * no longer holds, `GraphReadRefusal` for a span the file is too short for — and the run reads that as the read
 * having moved rather than as a failure of the update it is running (`movedRead`, and the publication's own
 * recheck). Every other failure of a reader — a store error, a statement a stage wrote wrong — is rethrown: it is
 * no movement of the graph, and a generation is never replaced for it.
 */
async function answerNow(
  reader: UnitGraphReader,
  query: string,
): Promise<{ readonly kind: 'read'; readonly rows: readonly unknown[] } | { readonly kind: 'unanswered'; readonly reason: string }> {
  try {
    return { kind: 'read', rows: await withSpan('graph.orchestrator.answerNow', {}, async () => await reader.query(query)) };
  } catch (error) {
    if (error instanceof SnapshotError || error instanceof GraphReadRefusal) return { kind: 'unanswered', reason: error.message };
    throw error;
  }
}

/** One read's text as a sentence names it: its first 160 code points, cut with an ellipsis. */
function readNamed(query: string): string {
  const points = [...query];
  return points.length <= 160 ? query : `${points.slice(0, 159).join('')}…`;
}

/** The plan rows of one run, by unit id. */
async function runPlans(orchestrator: FillOrchestrator, runId: string): Promise<Map<string, UnitPlanRecord>> {
  return new Map((await readRunPlans(orchestrator.database, runId)).map((plan) => [plan.unitId, plan]));
}

/** The plan row of one unit, raised when the run holds none for it. */
async function planOf(orchestrator: FillOrchestrator, unit: UnitRecord): Promise<UnitPlanRecord> {
  const plan = await readUnitPlan(orchestrator.database, unit.unitId, unit.generation);
  if (plan === null) raise(`no plan is recorded for unit "${unit.unitId}" generation ${unit.generation}: every unit is planned before it runs`);
  return plan;
}

type RunStateReader = () => Promise<RunStateSnapshot>;

/** How many of a run's units stand in one of the states named. */
const countIn = (units: readonly UnitRecord[], states: readonly UnitState[]): number =>
  units.filter((unit) => states.includes(unit.state)).length;

/** The states an admitted unit holds a slot of the run in. */
const ADMITTED_STATES: readonly UnitState[] = ['ready', 'running'];

/** The states an attempt holds a lease in: a lapse in any of them is the same lapse, whatever step the attempt had reached. */

/** The states a generation is live in: those a cancellation revokes and a staleness replaces. */
const LIVE_STATES: readonly UnitState[] = ['planned', 'ready', 'running', 'waiting_children', 'retry_wait', 'blocked'];

// ---------------------------------------------------------------------------------------------
// Planning
// ---------------------------------------------------------------------------------------------

/** One unit the run planned, as the orchestrator created or found it. */
interface PlannedUnit {
  readonly unitId: string;
  readonly stageId: string;
  readonly stageUnitId: string;
  readonly scope: string;
  readonly generation: number;
  readonly stagePosition: number;
  readonly planPosition: number;
  readonly state: UnitState;
  /** True when this planning created the unit; false when the identity already had one. */
  readonly created: boolean;
}

/** What one planning attempt gave. */
export type PlanOutcome =
  | {
    readonly outcome: 'planned';
    readonly run: RunRecord;
    readonly graph: DerivedStageGraph;
    readonly snapshot: RunSnapshot;
    readonly configurationDigest: string;
    readonly units: readonly PlannedUnit[];
    /** The units this run found already theirs, with their inputs unchanged: nothing to do for them. */
    readonly reused: readonly string[];
    /** The enabled stages whose plan found a producer's inputs but nothing in them (decision 0027's distinction). */
    readonly foundNothing: readonly string[];
    /** The units the run's planning stopped short of because of the run's own unit bound (madarch-huq3.2). */
    readonly leftOut: number;
  }
  | { readonly outcome: 'blocked'; readonly run: RunRecord; readonly starvation: readonly StarvationPath[]; readonly path: string }
  | { readonly outcome: 'refused'; readonly run: RunRecord; readonly code: string; readonly reason: string };

/**
 * Plans one run: derives the stage graph from the registry, refuses a run whose
 * recorded configuration no longer stands, snapshots what it resolved, asks
 * every enabled stage for its units, records each unit's place in the plan and
 * starts the run. A required capability no enabled stage produces blocks the run
 * with the starvation path the registry derived, rather than starting work that
 * can never run.
 */

interface RunSweepState {
  readonly propagated: Set<string>;
  readonly checkedOwn: Map<string, string>;
  lastDeltaSeq: string;
}

const runSweepStates = new WeakMap<FillOrchestrator, Map<string, RunSweepState>>();

function sweepStateFor(orchestrator: FillOrchestrator, runId: string, initialDeltaSeq: string): RunSweepState {
  let byRun = runSweepStates.get(orchestrator);
  if (byRun === undefined) {
    byRun = new Map<string, RunSweepState>();
    runSweepStates.set(orchestrator, byRun);
  }
  let state = byRun.get(runId);
  if (state === undefined) {
    state = { propagated: new Set<string>(), checkedOwn: new Map<string, string>(), lastDeltaSeq: initialDeltaSeq };
    byRun.set(runId, state);
  }
  return state;
}

/**
 * Proves whether this run has zero delta against the product's latest succeeded run (same configuration,
 * same snapshot, same bounds, no graph mutation since completion, all baseline roots still published and
 * clean with identical cache keys and zero open deferred groups). When proven, records one baseline-run
 * pointer and starts the run with zero new unit generations and zero per-unit inheritance writes.
 */
async function tryProvenNoOpReuse(
  orchestrator: FillOrchestrator,
  options: {
    readonly run: RunRecord;
    readonly graph: DerivedStageGraph;
    readonly snapshot: RunSnapshot;
    readonly configurationDigest: string;
    readonly at: number;
  },
): Promise<PlanOutcome | null> {
  const { run, graph, snapshot, configurationDigest, at } = options;
  if (run.state === 'running') return null;
  const database = orchestrator.database;
  const prevRun = await readLatestPriorRun(database, orchestrator.product, run.runId);
  if (prevRun === null || prevRun.state !== 'succeeded') return null;
  const [prevConfig, prevBounds] = await Promise.all([
    readRunConfiguration(database, prevRun.runId),
    readRunBounds(database, prevRun.runId),
  ]);
  if (prevConfig === null || prevConfig.digest !== configurationDigest) return null;
  if (canonicalJson(prevConfig.snapshot) !== canonicalJson(snapshot)) return null;
  if (prevBounds.leftOutUnits > 0 || prevBounds.maxUnits !== (orchestrator.limits.maxUnits ?? null)) return null;

  const proofSnapshot = await snapshotTransaction(database, async tx => {
    const proofStamp = await storeStampIn(tx);
    if (await hasGraphMutationSinceRunIn(tx, { previousRunId: prevRun.runId, currentRunId: run.runId, product: orchestrator.product })) {
      return null;
    }
    const [ownUnits, inheritedUnits, prevBaselineId] = await Promise.all([
      readRunUnitsIn(tx, prevRun.runId),
      readRunInheritedUnitsIn(tx, prevRun.runId),
      readRunBaselineIdIn(tx, prevRun.runId),
    ]);
    return {
      proofStamp,
      coverageRunId: prevBaselineId ?? prevRun.runId,
      baselineUnits: [...ownUnits, ...inheritedUnits],
    };
  });
  if (proofSnapshot === null) return null;
  const { proofStamp, coverageRunId, baselineUnits } = proofSnapshot;
  const enabledStages = new Set(graph.order);
  const rootById = new Map<string, UnitRecord>();
  for (const unit of baselineUnits) {
    if (unit.state !== 'published') continue;
    if (unit.scopeKey.includes('#') || addressedCheckProducer(unit.scopeKey) !== unit.scopeKey) continue;
    if (!enabledStages.has(unit.stageId)) return null;
    const stage = stageOf(orchestrator, unit.stageId);
    if (stage.finalizesDeferred !== undefined && unit.scopeKey === stage.finalizesDeferred) continue;
    if (!rootById.has(unit.unitId)) rootById.set(unit.unitId, unit);
  }
  const roots = [...rootById.values()].sort((left, right) => byCodePoint(left.unitId, right.unitId));
  if (roots.length === 0) return null;

  const [standingList, plans] = await Promise.all([
    snapshotTransaction(database, tx => readUnitsNamedIn(tx, roots.map(root => root.unitId))),
    readUnitPlans(database, roots.map(root => ({ unitId: root.unitId, generation: root.generation }))),
  ]);
  const standingById = new Map(standingList.map(unit => [unit.unitId, unit] as const));

  const deferredCheckIds: string[] = [];
  for (const [index, root] of roots.entries()) {
    const standing = standingById.get(root.unitId);
    const plan = plans[index] ?? null;
    if (standing === undefined || standing.generation !== root.generation || standing.state !== 'published' || plan === null) {
      return null;
    }
    const stage = stageOf(orchestrator, standing.stageId);
    if (stage.unitScheduling?.(plan.stageUnitId, plan.scope)?.reuseAcrossRuns === false) return null;
    if (stage.id === PLUGIN_TURN_STAGE_ID) {
      if (standing.outcome === 'inapplicable' || standing.end === 'inapplicable' || !completionClean(standing)) {
        return null;
      }
    }
    const key = await cacheKeyOf(orchestrator, standing, plan);
    if (key.versions['agent-execution'] === '' || key.digest !== standing.inputsDigest) {
      return null;
    }
    if (stage.finalizesDeferred !== undefined) deferredCheckIds.push(standing.unitId);
  }
  if (deferredCheckIds.length > 0) {
    const settlements = await readPublishedSettlements(database, deferredCheckIds);
    for (const unitId of deferredCheckIds) {
      const standing = standingById.get(unitId)!;
      const settled = settlements.get(unitId);
      if (settled !== undefined && settled.generation === standing.generation && settled.settlement.open.length > 0) {
        return null;
      }
    }
  }

  let startedEvent: FillProgressEvent | undefined;
  const started = await writeOrchestration(database, async tx => {
    await lockFillScope(tx, run.runId);
    if ((await storeStampIn(tx)) !== proofStamp) return { outcome: 'stale' as const };
    await recordRunBaselineIn(tx, { runId: run.runId, baselineRunId: coverageRunId });
    await recordRunBoundsIn(tx, {
      runId: run.runId,
      maxUnits: orchestrator.limits.maxUnits ?? null,
      retries: orchestrator.limits.retries,
      plannedUnits: 0,
      leftOutUnits: 0,
    });
    const step = await advanceRunIn(tx, { runId: run.runId, event: { type: 'start', at, stages: graph.order.length } });
    if (step.ok) {
      startedEvent = await appendProgressIn(tx, {
        runId: run.runId,
        at,
        stage: '',
        unitId: '',
        generation: null,
        kind: 'run-started',
        summary: `the run verified unchanged coverage from ${coverageRunId} across ${graph.order.length} ${graph.order.length === 1 ? 'stage' : 'stages'}`,
      });
    }
    return { outcome: 'started' as const, step };
  });
  if (started.outcome === 'stale') return null;
  if (!started.step.ok) return { outcome: 'refused', run, code: started.step.refusal.code, reason: started.step.refusal.reason };
  if (startedEvent !== undefined) await orchestrator.sink?.(startedEvent);
  return {
    outcome: 'planned',
    run: started.step.record,
    graph,
    snapshot,
    configurationDigest,
    units: [],
    reused: roots.map(root => root.unitId),
    foundNothing: [],
    leftOut: 0,
  };
}

export async function planRun(orchestrator: FillOrchestrator, options: { readonly runId: string }): Promise<PlanOutcome> {
  const database = orchestrator.database;
  const at = orchestrator.clock();
  const run = await readRun(database, options.runId);
  if (run === null) {
    raise(`no run ${options.runId} is recorded: a run is created before it is planned`);
  }
  if (run.state !== 'created' && run.state !== 'planning' && run.state !== 'running') {
    return { outcome: 'refused', run, code: 'fill-orchestrator/run-not-plannable', reason: `fill-orchestrator: run "${run.runId}" is ${run.state}; only a created, planning or running run is planned` };
  }

  const read = deriveStageGraph(orchestrator.registry, await orchestrator.configuration());
  if (!read.ok) {
    // A graph that does not read at all is refused where it stands; a graph that reads but starves a
    // consumer is a run that planned and is then blocked, which is what the machine's own path is.
    const onlyStarved = read.config.length === 0 && read.problems.length === 0 && read.cycles.length === 0 && read.starvation.length > 0;
    if (!onlyStarved) {
      const faults = [
        ...read.config.map((error) => `${error.file}:${error.line}: ${error.path}: ${error.message}`),
        ...read.problems.map((problem) => `${problem.stage}${problem.file === undefined ? '' : ` (${problem.file}:${problem.line ?? 1})`} ${problem.path}: ${problem.message}`),
        ...read.cycles.map((cycle) => `stage cycle ${cycle.join(' → ')}`),
      ];
      return { outcome: 'refused', run, code: 'fill-orchestrator/stage-graph-does-not-read', reason: `fill-orchestrator: the fill's stage graph does not read for run "${run.runId}": ${faults.join('; ')}` };
    }
  }
  const snapshot = await orchestrator.snapshot();
  // A graph that does not read resolved no configuration at all, and the digest says so in the
  // starvation's own words rather than claiming the digest of the empty set of stages.
  const configurationDigest = read.ok
    ? snapshotStageConfigurations(read.graph.stages)
    : canonicalJsonDigest({ starved: read.starvation.map((path) => path.path).sort(byCodePoint) });
  let planningEvent: FillProgressEvent | undefined;
  const preparation = await writeOrchestration(database, async tx => {
    await lockFillScope(tx, run.runId);
    const current = await readRunIn(tx, run.runId);
    const recorded = await recordRunConfigurationIn(tx, { runId: run.runId, digest: configurationDigest, snapshot, at });
    if (recorded.digest !== configurationDigest || current?.state !== 'created') return { recorded };
    const planned = await advanceRunIn(tx, { runId: run.runId, event: { type: 'plan', at, configuration: configurationDigest } });
    if (planned.ok) planningEvent = await appendProgressIn(tx, { runId: run.runId, at, stage: '', unitId: '', generation: null, kind: 'run-planned', summary: `the run planned against ${snapshot.repository} at ${snapshot.commit}` });
    return { recorded, planned };
  });
  if (planningEvent !== undefined) await orchestrator.sink?.(planningEvent);
  if (preparation.recorded.digest !== configurationDigest) return {
    outcome: 'refused', run, code: 'fill-orchestrator/configuration-moved',
    reason: `fill-orchestrator: run "${run.runId}" planned with the configuration ${preparation.recorded.digest} and now resolves ${configurationDigest}: a run is planned once against what it resolved, and a changed product configuration is a new run`,
  };
  if (preparation.planned !== undefined && !preparation.planned.ok) return { outcome: 'refused', run, code: preparation.planned.refusal.code, reason: preparation.planned.refusal.reason };
  if (!read.ok || read.graph.order.length === 0) {
    // A starved consumer, or a graph with no enabled stage at all: the run planned and is blocked with
    // the path the derivation named, and nothing is planned for it.
    const starvation = read.ok ? [] : [...read.starvation].sort((left, right) => byCodePoint(left.path, right.path));
    const path = starvation.length > 0 ? starvation[0]!.path : 'the stage graph → enabled stages → none (every registered stage is disabled)';
    const blocked = await advanceRunWithProgress(orchestrator, { runId: run.runId, event: { type: 'block', at, starvationPath: path } }, { runId: run.runId, at, stage: '', unitId: '', generation: null, kind: 'run-blocked', summary: `the run is blocked: ${path}` });
    const record = blocked.ok ? blocked.record : run;
    if (blocked.ok) {

      // A blocked run is terminal: the product's chain is settled to quiescent with it, so the next run
      // for that product is not refused by a chain whose run can never finish.
      await settleChain(orchestrator, run.runId, await runEvidence(orchestrator, run.runId));
    }
    return { outcome: 'blocked', run: record, starvation, path };
  }
  const graph = read.graph;
  sweepStateFor(orchestrator, run.runId, await readStoreStamp(database));
  const noOp = await tryProvenNoOpReuse(orchestrator, { run, graph, snapshot, configurationDigest, at });
  if (noOp !== null) return noOp;

  const units: PlannedUnit[] = [];
  const reused: string[] = [];
  const foundNothing: string[] = [];
  // The run's own bound on the units it plans, every stage together (madarch-huq3.2): each stage is asked how much of its
  // plan still fits, and what does not fit is counted as left out rather than silently dropped.
  const bound = orchestrator.limits.maxUnits;
  let remaining = bound ?? Number.POSITIVE_INFINITY;
  let leftOut = 0;
  // The watermark every attempt of this planning records (madarch-tzte.26.3):
  // what the run has published by now — nothing at a first planning, the
  // publications of its earlier attempts at a resumed one.
  const publishedByNow = await readRunPublicationCount(database, run.runId);
  for (const [stagePosition, stageId] of graph.order.entries()) {
    let stage: StagePlanOutcome & { readonly refusal?: PlanRefusal };
    try {
      stage = await planStageUnits(orchestrator, { run, graph, stageId, stagePosition, at, ...(bound === undefined ? {} : { remaining }) });
    } catch (error) {
      throw error;
    }
    if (stage.refusal !== undefined) return { outcome: 'refused', run, code: stage.refusal.code, reason: stage.refusal.reason };
    units.push(...stage.units);
    reused.push(...stage.reused);
    if (stage.foundNothing) foundNothing.push(stageId);
    leftOut += stage.leftOut;
    if (bound !== undefined) remaining = Math.max(0, remaining - stage.units.length - stage.reused.length);
    // Record every unit the stage named, including inherited and omitted units. Only a stage that
    // named none can run again after its producers publish (madarch-tzte.26.3).
    const stageEvent = await writeOrchestration(database, async tx => {
      await lockFillScope(tx, run.runId);
      await recordRunStagePlannedIn(tx, { runId: run.runId, stageId, units: stage.units.length + stage.reused.length + stage.leftOut, publications: publishedByNow, at });
      return await appendProgressIn(tx, {
      runId: run.runId, at, stage: stageId, unitId: '', generation: null, kind: 'stage-planned',
      summary: `stage ${stageId} planned ${stage.units.length} ${stage.units.length === 1 ? 'unit' : 'units'}${stage.reused.length > 0 ? ` and inherited ${stage.reused.length}` : ''}`,
    });
    });
    await orchestrator.sink?.(stageEvent);
  }

  const bounds = await recordBounds(orchestrator, { runId: run.runId, at, maxUnits: bound ?? null, retries: orchestrator.limits.retries, plannedUnits: units.length + reused.length, leftOutUnits: leftOut });
  if (bounds !== undefined) await orchestrator.sink?.(bounds);
  if (run.state !== 'running') {
    const started = await advanceRunWithProgress(orchestrator, { runId: run.runId, event: { type: 'start', at, stages: graph.order.length } }, { runId: run.runId, at, stage: '', unitId: '', generation: null, kind: 'run-started', summary: `the run started ${graph.order.length} stages: ${graph.order.join(', ')}` });
    if (!started.ok) return { outcome: 'refused', run, code: started.refusal.code, reason: started.refusal.reason };

    return { outcome: 'planned', run: started.record, graph, snapshot, configurationDigest, units, reused, foundNothing, leftOut };
  }
  return { outcome: 'planned', run, graph, snapshot, configurationDigest, units, reused, foundNothing, leftOut };
}

/**
 * Records what the run's press bound it to and what its planning made of that bound, and says it in the run's own
 * progress when the bound left units out (madarch-huq3.2): a run that planned less than its stages named is never
 * mistaken for one that planned everything.
 */
async function recordBounds(
  orchestrator: Pick<FillOrchestrator, 'database' | 'clock'>,
  options: { readonly runId: string; readonly at: number; readonly maxUnits: number | null; readonly retries: number; readonly plannedUnits: number; readonly leftOutUnits: number },
): Promise<FillProgressEvent | undefined> {
  return await writeOrchestration(orchestrator.database, async tx => {
    await lockFillScope(tx, options.runId);
    // The numbers are the run's, not a delta: a planning epoch that replaced the plan writes what the run now holds, so a
    // resumed run never counts its units twice and the units a stage's plan left out are counted once.
    const bounds: RunBounds = { maxUnits: options.maxUnits, retries: options.retries, plannedUnits: options.plannedUnits, leftOutUnits: options.leftOutUnits };
    const previous = await readRunBoundsIn(tx, options.runId);
    await recordRunBoundsIn(tx, { runId: options.runId, ...bounds });
    if (bounds.leftOutUnits === previous.leftOutUnits || bounds.leftOutUnits === 0) return undefined;
    return await appendProgressIn(tx, {
      runId: options.runId, at: options.at, stage: '', unitId: '', generation: null, kind: 'run-plan-bounded',
      summary: `the run planned ${bounds.plannedUnits} of the units its stages name: its bound of ${bounds.maxUnits ?? '?'} units left ${bounds.leftOutUnits} out`,
    });
  });
}


/** What planning one stage of a run gave. */
interface StagePlanOutcome {
  readonly stageId: string;
  readonly units: readonly PlannedUnit[];
  readonly reused: readonly string[];
  readonly foundNothing: boolean;
  /** The units of the stage's plan this planning did not take because the run's bound stood in the way. */
  readonly leftOut: number;
}

/** The refusal planning one unit ended on, with the machine's own code and words. */
interface PlanRefusal {
  readonly code: string;
  readonly reason: string;
}

/**
 * Asks one stage for its units and records each unit's place in the plan: the
 * body of a planning wave. A unit whose identity holds a published generation
 * of another run is inherited when 0026's whole cache key stands and replaced
 * when it moved; anything else another run holds is refused, because two runs
 * may not work one unit.
 */
async function planStageUnits(
  orchestrator: FillOrchestrator,
  options: { readonly run: RunRecord; readonly graph: DerivedStageGraph; readonly stageId: string; readonly stagePosition: number; readonly at: number; readonly remaining?: number },
): Promise<StagePlanOutcome & { readonly refusal?: PlanRefusal }> {
  // One step of the fill is one span: the stage's plan and every unit it recorded, under the step's name.
  return await withSpan('fill.step', { 'madarch.step': options.stageId, 'madarch.run': options.run.runId }, async (span) => {
    const answer = await planStageUnitsSpanned(orchestrator, options);
    span.setAttribute('madarch.units', answer.units.length);
    span.setAttribute('madarch.reused', answer.reused.length);
    if (answer.leftOut > 0) span.setAttribute('madarch.leftOut', answer.leftOut);
    if (answer.foundNothing) span.setAttribute('madarch.found', 'nothing');
    if (answer.refusal !== undefined) span.setAttribute('madarch.refusal', answer.refusal.code);
    return answer;
  });
}

type PlanningReads = Pick<FillOrchestrator, 'database' | 'registry' | 'inputs' | 'graph'>;

type CrossRunDecision =
  | { readonly state: 'reuse' }
  | { readonly state: 'plan' | 'unknown'; readonly cause: string };

/** Applies only to a standing generation owned by another run. In-run freshness uses generationFresh. */
async function crossRunDecision(
  orchestrator: PlanningReads, ref: UnitRef, unit: UnitRecord | null, key: CacheKeyParts, settlement?: DeferredSettlement,
): Promise<CrossRunDecision> {
  const stage = stageOf(orchestrator, ref.stageId);
  if (stage.unitScheduling?.(ref.stageUnitId, ref.scope)?.reuseAcrossRuns === false) {
    return { state: 'plan', cause: 'the work this unit finishes belongs to the run that recorded it' };
  }
  if (unit?.state === 'published' && stage.id === PLUGIN_TURN_STAGE_ID) {
    if (unit.outcome === 'inapplicable' || unit.end === 'inapplicable') {
      return { state: 'plan', cause: 'the unit must recheck its applicability in this run' };
    }
    if (!completionClean(unit)) {
      return { state: 'plan', cause: 'the previous result was incomplete' };
    }
  }
  if (unit === null) return { state: 'plan', cause: 'no previous generation' };
  if (unit.state === 'stale') return { state: 'plan', cause: 'the previous generation is stale' };
  if (unit.state !== 'published') {
    const owner = await readRun(orchestrator.database, unit.runId);
    return owner === null || ENDED_RUN_STATES.includes(owner.state)
      ? { state: 'plan', cause: 'the previous run ended without publishing this generation' }
      : { state: 'unknown', cause: 'another fill owns the current generation' };
  }
  if (key.versions['agent-execution'] === '') {
    return { state: 'unknown', cause: 'the agent execution settings are not fully resolved' };
  }
  if (stage.finalizesDeferred !== undefined) {
    const { open } = settlement ?? await readDeferredSettlement(orchestrator.database, unit);
    if (open.length > 0) {
      return { state: 'plan', cause: `the previous run left confirmed deferred groups unsettled: ${open.map(group => `${group.operationKey}/${group.groupKey}`).join(', ')}` };
    }
  }
  const verdict = await generationFresh(orchestrator, unit, key);
  return verdict.fresh ? { state: 'reuse' } : { state: 'plan', cause: verdict.cause };
}

/** Forecasts a known root without creating a run, generation, or plan row. */
export async function predictUnitReuse(orchestrator: PlanningReads, ref: UnitRef): Promise<CrossRunDecision> {
  const key = await cacheKeyFor(orchestrator, ref);
  return await crossRunDecision(orchestrator, ref, await readUnit(orchestrator.database, ref.unitId), key);
}

/** One stage's planning wave, with the step's span already around it. */
async function planStageUnitsSpanned(
  orchestrator: FillOrchestrator,
  options: { readonly run: RunRecord; readonly graph: DerivedStageGraph; readonly stageId: string; readonly stagePosition: number; readonly at: number; readonly remaining?: number },
): Promise<StagePlanOutcome & { readonly refusal?: PlanRefusal }> {
  const database = orchestrator.database;
  const { run, stageId, stagePosition, at } = options;
  const units: PlannedUnit[] = [];
  const reused: string[] = [];
  const stage = stageOf(orchestrator, stageId);
  const plan: StagePlan = await stage.plan(await orchestrator.graph({ stageId, stageUnitId: '', unitId: '', scope: '', generation: 0 }));
  // The run's bound takes a prefix of the stage's plan in its own order (madarch-huq3.2): the units past it are counted as
  // left out, and neither their inputs nor their cache keys are read, because the run is not going to work them.
  const taken = options.remaining === undefined ? plan.units.length : Math.max(0, Math.min(plan.units.length, options.remaining));
  const leftOut = plan.units.length - taken;
  const foundNothing = plan.coverage === 'nothing-found' && leftOut === 0;
  // What the stage's standing publications settled is read ONCE for the whole wave, not once per unit a run might
  // inherit: a wave of twenty candidates costs one batched settlement read (ALX-2113). A stage without a finalizing
  // barrier leaves no deferred group behind, so nothing of its publications awaits one.
  const standing = stage.finalizesDeferred === undefined || taken === 0
    ? new Map<string, { readonly generation: number; readonly settlement: DeferredSettlement }>()
    : await readPublishedSettlements(database, plan.units.slice(0, taken).map((scope) => unitIdFor(stageId, scope.id)));
  if (foundNothing) {
    // Decision 0027's distinction, made durable: a producer that found nothing is reported, so nobody
    // reads a plan of no units as a capability nothing produces.
    await emit(orchestrator, { runId: run.runId, at, stage: stageId, unitId: '', generation: null, kind: 'stage-found-nothing', summary: `stage ${stageId} read its producer's inputs and found nothing to plan in them` });
  }
  const takenScopes = plan.units.slice(0, taken);
  const existingById = takenScopes.length === 0
    ? new Map<string, UnitRecord>()
    : new Map((await snapshotTransaction(database, tx => readUnitsNamedIn(tx, takenScopes.map((scope) => unitIdFor(stageId, scope.id))))).map((unit) => [unit.unitId, unit] as const));
  const pendingInherited: { readonly unitId: string; readonly generation: number; readonly inputsDigest: string }[] = [];
  const flushPendingInherited = async (): Promise<void> => {
    if (pendingInherited.length === 0) return;
    const batch = pendingInherited.splice(0, pendingInherited.length);
    const inheritedEvents = await writeOrchestration(database, async tx => {
      await lockFillScope(tx, run.runId);
      const currentList = await readUnitsNamedIn(tx, batch.map((item) => item.unitId));
      const currentById = new Map(currentList.map((unit) => [unit.unitId, unit] as const));
      for (const item of batch) {
        const current = currentById.get(item.unitId);
        if (current?.generation !== item.generation || current.state !== 'published' || current.inputsDigest !== item.inputsDigest) {
          raise(`unit "${item.unitId}" changed while inheritance was prepared`);
        }
      }
      if (batch.length === 1) {
        await recordInheritedUnitIn(tx, { runId: run.runId, unitId: batch[0]!.unitId, generation: batch[0]!.generation });
      } else {
        await recordInheritedUnitsBatchIn(tx, { runId: run.runId, units: batch });
      }
      return await appendProgressBatchIn(tx, batch.map((item) => ({
        runId: run.runId, at, stage: stageId, unitId: item.unitId, generation: item.generation,
        kind: 'unit-inherited' as const,
        summary: `${item.unitId} generation ${item.generation} verified unchanged for this run`,
      })));
    });
    for (const event of inheritedEvents) await orchestrator.sink?.(event);
  };
  for (const [planPosition, scope] of takenScopes.entries()) {

    const unitId = unitIdFor(stageId, scope.id);
    const ref: UnitRef = { stageId, stageUnitId: scope.id, unitId, scope: scope.scope, generation: 1 };
    const cache = await cacheKeyFor(orchestrator, ref);
    const { digest } = cache;
    let plannedEvent: FillProgressEvent | undefined;
    const preRead = existingById.get(unitId);
    const usePreRead = preRead !== undefined && preRead.runId !== run.runId;
    if (!usePreRead) await flushPendingInherited();
    const { before, answer } = usePreRead
      ? { before: preRead, answer: preRead }
      : await ownTransaction(here(), orchestrator, `planUnit(${unitId})`, ['node','edge','assertion'], async executor => {
        await lockFillScope(executor, run.runId);
        const before = await readUnitIn(executor, unitId);
        const answer = await createUnitIn(executor, {
          unitId, product: orchestrator.product, runId: run.runId, stageId,
          scopeKey: scope.id, inputsDigest: digest, retries: orchestrator.limits.retries, at,
        });
        if (answer.runId === run.runId) await recordUnitPlanIn(executor, {
          unitId, generation: answer.generation, runId: run.runId, stageId, stageUnitId: scope.id,
          scope: scope.scope, stagePosition, planPosition, at, cacheVersions: cache.versions,
        });
        if (before === null && answer.runId === run.runId) plannedEvent = await appendProgressIn(executor, { runId: run.runId, at, stage: stageId, unitId, generation: answer.generation, kind: 'unit-planned', summary: `planned ${unitId} (${scope.scope})` });
        return { before, answer };
      });
    if (answer.runId !== run.runId) {
        // Another run owns this identity. Only an eligible publication can be inherited. The replacement
        // and retry paths below open a new generation, subject to the same ownership checks.
        if (answer.state === 'published' || answer.state === 'stale') {
          if (answer.state === 'published') {
            const settled = standing.get(unitId);
            const verdict = await crossRunDecision(orchestrator, ref, answer, cache,
              settled?.generation === answer.generation ? settled.settlement : undefined);
            if (verdict.state === 'reuse') {
              pendingInherited.push({ unitId, generation: answer.generation, inputsDigest: answer.inputsDigest });
              reused.push(unitId);
              continue;
            }
            await flushPendingInherited();
            // The invalidation that marks the publication stale, the generation that replaces it and the plan row that
            // records it are one write: the run that does it is re-read by both steps inside this transaction, so a
            // cancellation that lands while this planning read the cache key leaves no stale generation without its
            // replacement and no replacement under a run that ended (ALX-2098, madarch-47vw.10).
            let staleEvent: FillProgressEvent | undefined;
            let generationEvent: FillProgressEvent | undefined;
            const renewal = await writeOrchestration(database, async tx => {
              await lockFillScope(tx, run.runId);
              const current = await readUnitIn(tx, unitId);
              if (current === null || current.generation !== answer.generation || current.state !== answer.state || current.inputsDigest !== answer.inputsDigest) raise(`unit "${unitId}" changed while the replacement of generation ${String(answer.generation)} was prepared`);
              const invalidated = await advanceUnitIn(tx, { unitId, actingRunId: run.runId, event: { type: 'invalidate', at, replacement: answer.generation + 1, cause: `the run ${run.runId} plans a replacement: ${verdict.cause}` } });
              if (!invalidated.ok) return { outcome: 'invalidated' as const, step: invalidated };
              staleEvent = await appendProgressIn(tx, { runId: run.runId, at, stage: stageId, unitId, generation: answer.generation, kind: 'unit-stale', summary: `${unitId} went stale (${verdict.cause}); generation ${answer.generation + 1} replaces it` });
              const replaced = await replaceStaleGenerationIn(tx, { unitId, runId: run.runId, inputsDigest: digest, retries: orchestrator.limits.retries, at });
              if (!replaced.ok) return { outcome: 'replaced' as const, step: replaced };
              await recordUnitPlanIn(tx, {
                unitId, generation: replaced.record.generation, runId: run.runId, stageId, stageUnitId: scope.id,
                scope: scope.scope, stagePosition, planPosition, at, cacheVersions: cache.versions,
              });
              generationEvent = await appendProgressIn(tx, { runId: run.runId, at, stage: stageId, unitId, generation: replaced.record.generation, kind: 'unit-planned', summary: `planned ${unitId} (${scope.scope}) as generation ${replaced.record.generation}, replacing the stale generation ${answer.generation} this unit stood on` });
              return { outcome: 'planned' as const, step: replaced };
            });
            if (renewal.outcome === 'invalidated') {
              return { stageId, units, reused, foundNothing, leftOut, refusal: { code: renewal.step.refusal.code, reason: `fill-orchestrator: unit "${unitId}" could not be invalidated for run "${run.runId}": ${renewal.step.refusal.reason}` } };
            }
            if (renewal.outcome === 'replaced') {
              return { stageId, units, reused, foundNothing, leftOut, refusal: { code: renewal.step.refusal.code, reason: `fill-orchestrator: unit "${unitId}" could not be replaced for run "${run.runId}": ${renewal.step.refusal.reason}` } };
            }
            if (staleEvent !== undefined) await orchestrator.sink?.(staleEvent);
            if (generationEvent !== undefined) await orchestrator.sink?.(generationEvent);
            units.push({ unitId, stageId, stageUnitId: scope.id, scope: scope.scope, generation: renewal.step.record.generation, stagePosition, planPosition, state: renewal.step.record.state, created: true });
            continue;
          }
          await flushPendingInherited();
          let generationEvent: FillProgressEvent | undefined;
          const replaced = await writeOrchestration(database, async tx => {
            await lockFillScope(tx, run.runId);
            const replaced = await replaceStaleGenerationIn(tx, { unitId, runId: run.runId, inputsDigest: digest, retries: orchestrator.limits.retries, at });
            if (replaced.ok) {
          await recordUnitPlanIn(tx, {
            unitId, generation: replaced.record.generation, runId: run.runId, stageId, stageUnitId: scope.id,
            scope: scope.scope, stagePosition, planPosition, at, cacheVersions: cache.versions,
          });
              generationEvent = await appendProgressIn(tx, { runId: run.runId, at, stage: stageId, unitId, generation: replaced.record.generation, kind: 'unit-planned', summary: `planned ${unitId} (${scope.scope}) as generation ${replaced.record.generation}, replacing the stale generation ${answer.generation} this unit stood on` });
            }
            return replaced;
          });
          if (!replaced.ok) {
            return { stageId, units, reused, foundNothing, leftOut, refusal: { code: replaced.refusal.code, reason: `fill-orchestrator: unit "${unitId}" could not be replaced for run "${run.runId}": ${replaced.refusal.reason}` } };
          }
          units.push({ unitId, stageId, stageUnitId: scope.id, scope: scope.scope, generation: replaced.record.generation, stagePosition, planPosition, state: replaced.record.state, created: true });
          if (generationEvent !== undefined) await orchestrator.sink?.(generationEvent);
          continue;
        }
        await flushPendingInherited();
        // A generation that published nothing, of a run that has ended, is the unit's last attempt: a new fill retries
        // it with a fresh budget rather than refusing forever. A generation such a run left live without publishing it —
        // a crash between the run's end and the settlement of its units, or one a run that ended before it settled what
        // it held left behind — is released first the way that run's own end releases it, the cancel such a run's
        // generations still take, and the retry opens this run's generation over it in the same transaction, so a run
        // the stand still holds never blocks every later fill (ALX-2023, madarch-47vw.8). Only a generation of a run
        // that has not ended — a unit another run is working — is refused, which is what "a unit is worked by one run at
        // a time" says.
        const owner = await readRun(database, answer.runId);
        const ended = owner === null || ENDED_RUN_STATES.includes(owner.state);
        if (ended && (RETRYABLE_UNIT_STATES.includes(answer.state) || LIVE_UNPUBLISHED_UNIT_STATES.includes(answer.state))) {
          let generationEvent: FillProgressEvent | undefined;
          const retried = await writeOrchestration(database, async tx => {
            await lockFillScope(tx, run.runId);
            const current = await readUnitIn(tx, unitId);
            const owner = current === null ? null : await readRunIn(tx, current.runId);
            if (current === null || current.generation !== answer.generation || (owner !== null && !ENDED_RUN_STATES.includes(owner.state))) raise(`unit "${unitId}" changed ownership while a retry was prepared`);
            if (!RETRYABLE_UNIT_STATES.includes(current.state)) {
              // Nothing may move a generation its run ended but the cancel the run's own end would have taken; a record
              // that stands elsewhere moved under this planning, so the retry is not prepared over a guess.
              if (!LIVE_UNPUBLISHED_UNIT_STATES.includes(current.state)) raise(`unit "${unitId}" stands ${current.state} while a retry was prepared`);
              const released = await advanceUnitIn(tx, { unitId, event: { type: 'cancel', at, cause: `run "${current.runId}" ended without publishing generation ${String(current.generation)}` } });
              if (!released.ok) return released;
            }
            const retried = await retryGenerationIn(tx, { unitId, runId: run.runId, inputsDigest: digest, retries: orchestrator.limits.retries, at });
            if (retried.ok) {
          await recordUnitPlanIn(tx, {
            unitId, generation: retried.record.generation, runId: run.runId, stageId, stageUnitId: scope.id,
            scope: scope.scope, stagePosition, planPosition, at, cacheVersions: cache.versions,
          });
              generationEvent = await appendProgressIn(tx, { runId: run.runId, at, stage: stageId, unitId, generation: retried.record.generation, kind: 'unit-planned', summary: `planned ${unitId} (${scope.scope}) as generation ${retried.record.generation}, retrying the ${answer.state} generation ${answer.generation} run "${answer.runId}" left` });
            }
            return retried;
          });
          if (!retried.ok) {
            return { stageId, units, reused, foundNothing, leftOut, refusal: { code: retried.refusal.code, reason: `fill-orchestrator: unit "${unitId}" could not be retried for run "${run.runId}": ${retried.refusal.reason}` } };
          }
          units.push({ unitId, stageId, stageUnitId: scope.id, scope: scope.scope, generation: retried.record.generation, stagePosition, planPosition, state: retried.record.state, created: true });
          if (generationEvent !== undefined) await orchestrator.sink?.(generationEvent);
          continue;
        }
        return {
          stageId, units, reused, foundNothing, leftOut,
          refusal: {
            code: 'fill-orchestrator/unit-in-another-run',
            reason: `fill-orchestrator: unit "${unitId}" stands ${answer.state} in run "${answer.runId}"${owner === null ? '' : `, which stands ${owner.state}`}, and run "${run.runId}" plans it: a unit is worked by one run at a time, so finish or cancel that run before this one plans the unit`,
          },
        };
      }
      const created = before === null;
      units.push({ unitId, stageId, stageUnitId: scope.id, scope: scope.scope, generation: answer.generation, stagePosition, planPosition, state: answer.state, created });
      if (plannedEvent !== undefined) await orchestrator.sink?.(plannedEvent);
    }
  await flushPendingInherited();
  return { stageId, units, reused, foundNothing, leftOut };
}

/**
 * The states a generation its run ended stands in without having published
 * anything: work the run's end revoked, never its answer, so a later run may
 * release it and open its own generation over it (madarch-47vw.8). `blocked`
 * stands among these states too but is retried as itself, from
 * `RETRYABLE_UNIT_STATES`.
 */
const LIVE_UNPUBLISHED_UNIT_STATES: readonly string[] = ['planned', 'ready', 'running', 'waiting_children', 'retry_wait'];

/**
 * The stages of one run that are due to be planned again (madarch-tzte.26.3):
 * the enabled stages that planned no unit, and that the run has published for
 * at any time of the run — the parent test is a publication of the run,
 * whenever it stood, because a publication after the attempt always moves the
 * count past the watermark, so nothing due is missed; a parent that published
 * earlier in the run costs an empty stage one plan call per publication batch,
 * each naming no unit when the plan is answered. A stage whose plan reads the
 * graph its producers write planned against the graph as it stood at the run's
 * planning, and a producer's publication can be exactly what its plan was
 * waiting to read. The watermark is the publication count the attempt
 * recorded, and a stage whose re-planning answered nothing is not asked again
 * until the run publishes past it. A stage whose last attempt named units is
 * not due: its plan is answered, and 0026's cache key decides what a later run
 * reuses.
 */
function stagesToReplan(
  graph: DerivedStageGraph,
  attempts: ReadonlyMap<string, { readonly publications: number; readonly units: number }>,
  publishedBy: ReadonlyMap<string, number>,
  publications: number,
): readonly { readonly stageId: string; readonly stagePosition: number }[] {
  const parentsOf = new Map<string, string[]>();
  for (const edge of graph.edges) parentsOf.set(edge.to, [...(parentsOf.get(edge.to) ?? []), edge.from]);
  const due: { stageId: string; stagePosition: number }[] = [];
  for (const [stagePosition, stageId] of graph.order.entries()) {
    const attempt = attempts.get(stageId);
    if (attempt === undefined || attempt.units > 0 || attempt.publications >= publications) continue;
    const parents = parentsOf.get(stageId) ?? [];
    if (!parents.some((parent) => (publishedBy.get(parent) ?? 0) > 0)) continue;
    due.push({ stageId, stagePosition });
  }
  return due;
}

/** What one re-planning of a run's empty stages gave. */
type ReplanOutcome =
  | {
    readonly outcome: 'planned';
    /** True when the re-planning planned at least one stage; false when none was due. */
    readonly planned: boolean;
    readonly run: RunRecord;
    readonly units: readonly PlannedUnit[];
    readonly reused: readonly string[];
    readonly foundNothing: readonly string[];
  }
  | { readonly outcome: 'refused'; readonly run: RunRecord; readonly code: string; readonly reason: string };

/**
 * Plans the run's stages that planned no unit and whose producers have
 * published since (madarch-tzte.26.3), as one planning epoch of the run: a
 * running run reopens its planning epoch for them and closes it again when
 * they are planned, so a completion is still guarded by a closed planning
 * epoch. This is the second planning epoch of the first fill: a run plans
 * before anything publishes, and a stage whose plan reads what its producers
 * write — the agent stages of 0026, whose plans name their units from the
 * graph — plans no unit there; planned again at the moment nothing else is
 * outstanding, it names them, and the first fill does its agent work in the
 * run that started it, without a second run, a person or a watcher. A run that
 * stands planning — one that crashed between the re-planning step and its
 * planning, or one a pause resumed — closes its epoch with whatever it plans
 * here, so the resume lands on the same result.
 */
async function replanAfterPublications(orchestrator: FillOrchestrator, options: { readonly runId: string }, state?: RunStateReader): Promise<ReplanOutcome> {
  const database = orchestrator.database;
  const run = (state === undefined ? await readRun(database, options.runId) : (await state()).run);
  if (run === null) raise(`no run ${options.runId} is recorded: a run is created before it plans`);
  if (run.state !== 'planning' && run.state !== 'running') return { outcome: 'planned', planned: false, run, units: [], reused: [], foundNothing: [] };
  const graph = await currentGraph(orchestrator, run.runId);
  const at = orchestrator.clock();
  const planning = await readRunPlanningSnapshot(database, run.runId);
  const attempts = new Map(planning.attempts.map((record) => [record.stageId, { publications: record.publications, units: record.units }]));
  const publishedBy = new Map(planning.stages.map((record) => [record.stageId, record.publications]));
  const publications = planning.publications;
  const due = stagesToReplan(graph, attempts, publishedBy, publications);
  if (due.length === 0) {
    if (run.state !== 'planning') return { outcome: 'planned', planned: false, run, units: [], reused: [], foundNothing: [] };
    // A run that stands planning with nothing due is one that crashed between
    // the re-planning step and its planning, or one a pause resumed: the epoch
    // closes with nothing left to plan.
    const started = await advanceRunWithProgress(orchestrator, { runId: run.runId, event: { type: 'start', at, stages: graph.order.length } }, { runId: run.runId, at, stage: '', unitId: '', generation: null, kind: 'run-started', summary: `the run started ${graph.order.length} stages: ${graph.order.join(', ')}` });
    if (!started.ok) return { outcome: 'refused', run, code: started.refusal.code, reason: started.refusal.reason };

    return { outcome: 'planned', planned: false, run: started.record, units: [], reused: [], foundNothing: [] };
  }
  const reopened = run.state === 'running'
    ? await advanceRun(database, { runId: run.runId, event: { type: 'replan', at, stages: due.length } })
    : { ok: true as const, record: run, transition: '', effects: [] as readonly string[] };
  if (!reopened.ok) {
    await emit(orchestrator, { runId: run.runId, at, stage: '', unitId: '', generation: null, kind: 'run-refused', summary: `the run's re-planning was refused: ${reopened.refusal.reason}` });
    return { outcome: 'refused', run, code: reopened.refusal.code, reason: reopened.refusal.reason };
  }
  const units: PlannedUnit[] = [];
  const reused: string[] = [];
  const foundNothing: string[] = [];
  // The run's remaining room under its own unit bound (madarch-huq3.2): a re-planning may not plan past it either, and what
  // it leaves out is recorded with the bound.
  const bound = orchestrator.limits.maxUnits;
  const heldBounds = await readRunBounds(database, run.runId);
  let leftOut = heldBounds.leftOutUnits;
  let remaining = bound === undefined ? Number.POSITIVE_INFINITY : Math.max(0, bound - heldBounds.plannedUnits);
  for (const { stageId, stagePosition } of due) {
    const stage = await planStageUnits(orchestrator, { run: reopened.record, graph, stageId, stagePosition, at, ...(bound === undefined ? {} : { remaining }) });
    if (stage.refusal !== undefined) {
      await emit(orchestrator, { runId: run.runId, at, stage: stageId, unitId: '', generation: null, kind: 'run-refused', summary: `the run's re-planning was refused: ${stage.refusal.reason}` });
      return { outcome: 'refused', run: reopened.record, code: stage.refusal.code, reason: stage.refusal.reason };
    }
    units.push(...stage.units);
    reused.push(...stage.reused);
    if (stage.foundNothing) foundNothing.push(stageId);
    leftOut += stage.leftOut;
    if (bound !== undefined) remaining = Math.max(0, remaining - stage.units.length - stage.reused.length);
    const stageEvent = await writeOrchestration(database, async tx => {
      await lockFillScope(tx, run.runId);
      await recordRunStagePlannedIn(tx, { runId: run.runId, stageId, units: stage.units.length + stage.reused.length + stage.leftOut, publications, at });
      return await appendProgressIn(tx, {
      runId: run.runId, at, stage: stageId, unitId: '', generation: null, kind: 'stage-planned',
      summary: `stage ${stageId} planned ${stage.units.length} ${stage.units.length === 1 ? 'unit' : 'units'}${stage.reused.length > 0 ? ` and inherited ${stage.reused.length}` : ''} once its producers published`,
    });
    });
    await orchestrator.sink?.(stageEvent);
  }
  const started = await advanceRunWithProgress(orchestrator, { runId: run.runId, event: { type: 'start', at, stages: graph.order.length } }, {
    runId: run.runId, at, stage: '', unitId: '', generation: null,
    kind: run.state === 'running' ? 'run-replanned' : 'run-started',
    summary: run.state === 'running'
      ? `the run reopened planning and planned ${due.length} ${due.length === 1 ? 'stage' : 'stages'}: ${due.map(stage => stage.stageId).join(', ')}`
      : `the run started ${graph.order.length} stages: ${graph.order.join(', ')}`,
  });
  if (!started.ok) return { outcome: 'refused', run: reopened.record, code: started.refusal.code, reason: started.refusal.reason };
  const bounded = await recordBounds(orchestrator, { runId: run.runId, at, maxUnits: bound ?? null, retries: orchestrator.limits.retries, plannedUnits: heldBounds.plannedUnits + units.length + reused.length, leftOutUnits: leftOut });
  if (bounded !== undefined) await orchestrator.sink?.(bounded);
  return { outcome: 'planned', planned: true, run: started.record, units, reused, foundNothing };
}

// ---------------------------------------------------------------------------------------------
// Admission
// ---------------------------------------------------------------------------------------------

/** One unit this pass admitted, with the job its admission created. */
interface AdmittedUnit {
  readonly unitId: string;
  readonly generation: number;
  readonly stageId: string;
  /** The queue priority its admission gave it: the earlier it stands, the higher. */
  readonly priority: number;
  /** The job's id, or null when the queue's singleton key already held an unfinished job for the unit. */
  readonly jobId: string | null;
}

/** What one admission pass did. */
interface AdmissionOutcome {
  readonly run: RunRecord;
  readonly admitted: readonly AdmittedUnit[];
  /** The units a slot refused this pass, in the order they were considered: they wait for one to free. */
  readonly waitingForSlot: readonly string[];
  readonly refused: readonly { readonly unitId: string; readonly code: string; readonly reason: string }[];
  readonly admittedNow: number;
  /**
   * The units this pass blocked because the producer they wait for did not complete: a block is movement, and a
   * pass that blocked a unit moved the run even though it admitted nothing (ALX-2118).
   */
  readonly blockedNow: number;
  readonly checksPlanned: number;
}

/** What a run's barrier found in the roots it waits for: ready with the generations it confirmed, still waiting, or a root that ended un-successfully. */
type BarrierReadiness =
  | { readonly state: 'ready'; readonly roots: readonly ConfirmedRoot[] }
  | { readonly state: 'waiting' }
  | { readonly state: 'blocked'; readonly reason: string };

/** A unit's recorded completion as a finalizer reads it: its terminal state and problems, never the words of its reason. */
function completionClean(unit: UnitRecord): boolean {
  return producerClean({ outcome: unit.outcome ?? 'failed', ...(unit.end === undefined ? {} : { end: unit.end }), ...(unit.problems === undefined ? {} : { problems: unit.problems }) });
}

/**
 * Whether the roots a run's barrier waits for published successfully, read under the run's own lock. Only the
 * units of THIS run's plan and the published generations it recorded through `system.run-inherited-unit` answer
 * for it: a published unit of another run that happens to hold the same name does not. A root answers through its
 * recorded completion — its terminal outcome, never the words of a reason — and a root that split answers only
 * once its join published it, so a failed, blocked, partial or unjoined root blocks the barrier instead of passing
 * it. An `inapplicable` answer is a producer's own result and counts as success.
 */
async function barrierReadinessIn(executor: SqlExecutor, options: { readonly runId: string; readonly stageId: string; readonly roots: readonly string[] }): Promise<BarrierReadiness> {
  const wanted = options.roots.map((root) => unitIdFor(options.stageId, root));
  // Only the roots are read, in one pass over their names, and no completion of the run's other units answers this
  // barrier: `readRunUnitsIn` read every unit the run holds, split descendants and all, under the write lock.
  const own = new Map((await readUnitsNamedIn(executor, wanted)).filter((unit) => unit.runId === options.runId).map((unit) => [unit.unitId, unit] as const));
  const inherited = new Map((await readRunInheritedUnitsIn(executor, options.runId)).map((unit) => [unit.unitId, unit] as const));
  const confirmed: ConfirmedRoot[] = [];
  // A root that ended with places unread and confirmed nothing of its own: it holds no group the barrier must finish,
  // and it is no settled work either when a sibling left groups the barrier WOULD replay over its partial answer.
  const unclean: { readonly unitId: string; readonly generation: number; readonly reason: string; readonly owes: boolean }[] = [];
  for (const unitId of wanted) {
    const unit = own.get(unitId) ?? inherited.get(unitId);
    if (unit === undefined) return { state: 'waiting' };
    if (unit.state === 'failed' || unit.state === 'blocked' || unit.state === 'cancelled' || unit.state === 'skipped') {
      return { state: 'blocked', reason: `required root ${unitId} generation ${unit.generation} ended ${unit.state}` };
    }
    if (unit.state !== 'published') return { state: 'waiting' };
    // The unit's own completion answers, inherited or not: an inherited alias renames the run, never the answer the
    // producing run recorded, so a partial answer stays partial through the inheritance.
    if (unit.outcome === undefined) return { state: 'blocked', reason: `required root ${unitId} generation ${unit.generation} published with no recorded completion` };
    if (!completionClean(unit)) {
      // A partial or problem-bearing answer blocks the barrier only where it OWES something: a turn that left places
      // unread confirms no deferred group (the host confirms a set only for a clean `complete`), so a root with nothing
      // open is settled work and the run reaches its end (owner's rule, 2026-11-15, `test/db-schema-path.test.ts`). A
      // root whose groups nothing finished, or whose own turn failed, is where finalization stops.
      unclean.push({ unitId, generation: unit.generation, owes: producerSucceeded(unit.outcome), reason: `completed as ${String(unit.outcome)}${unit.end === undefined ? '' : ` (${unit.end})`}${unit.problems === undefined || unit.problems === 0 ? '' : ` with ${String(unit.problems)} problem${unit.problems === 1 ? '' : 's'}`}` });
    }
    confirmed.push({ unitId, generation: unit.generation });
  }
  if (unclean.length > 0) {
    // ONE batched read answers what every root the barrier waits for still owes — its own confirmed set and every set a
    // leaf its join sealed carries — so readiness costs the same reads for twenty roots as for one (ALX-2113), and a
    // partial root is never admitted over a clean sibling's sealed leaf the way it was when only the roots themselves
    // were read.
    const settlements = await readDeferredSettlementsIn(executor, confirmed);
    for (const held of unclean) {
      const own = settlements.get(deferredSettlementKey(held.unitId, held.generation));
      if (held.owes && (own?.open.length ?? 0) > 0) {
        return { state: 'blocked', reason: `required root ${held.unitId} generation ${held.generation} ${held.reason} and left ${String(own!.open.length)} deferred group${own!.open.length === 1 ? '' : 's'} nothing may replay` };
      }
    }
    // A partial root beside a sibling that left confirmed deferred work: replaying the sibling's retirements would write
    // over an answer that never finished reading, so the barrier waits only where every root is clean or nothing at all is
    // open (ALX-2108). A run whose roots all answered cleanly, or whose groups are all closed, admits as before.
    for (const held of unclean) {
      for (const root of confirmed) {
        const settlement = settlements.get(deferredSettlementKey(root.unitId, root.generation));
        if (settlement === undefined || settlement.open.length === 0) continue;
        return { state: 'blocked', reason: `required root ${held.unitId} generation ${held.generation} ${held.reason}, while root ${root.unitId} generation ${root.generation} holds ${String(settlement.open.length)} confirmed deferred group${settlement.open.length === 1 ? '' : 's'} the barrier may not replay over it` };
      }
    }
  }
  return { state: 'ready', roots: confirmed };
}

/**
 * Admits the run's planned units within its resource limits: the run's own
 * `maxInFlight` slots and each stage's concurrency, taken in the admission order
 * — earlier stage first, then the plan's own importance with the unit's ageing
 * subtracted, then the unit id in code point order. The step, the slot's count
 * and the enqueue are one transaction of the database owner, so a slot is taken
 * under the run's own row lock and two admissions can never overfill it.
 */
function admissionDependencies(scheduling: FillUnitScheduling) {
  const strict = new Set(scheduling.after);
  const parents = new Set(scheduling.requiredParents?.flatMap(parent => parent.producers));
  return { strict, parents, gated: new Set([...strict, ...parents]) };
}

async function plannedParentRolesIn(
  tx: SqlExecutor, runId: string, stageId: string,
  roles: NonNullable<FillUnitScheduling['requiredParents']>,
  plannedUnits?: ReadonlyMap<string, UnitPlanRecord>,
) {
  const notInPlans = [...new Set(roles.flatMap(role => role.producers.map(producer => unitIdFor(stageId, producer))))]
    .filter(unitId => !plannedUnits?.has(unitId));
  const selected = new Set<string>();
  if (notInPlans.length > 0) {
    for (const producer of await readUnitsNamedIn(tx, notInPlans)) {
      if (producer.runId === runId) selected.add(producer.unitId);
    }
    if (notInPlans.some(unitId => !selected.has(unitId))) {
      for (const producer of await readRunInheritedUnitsIn(tx, runId)) selected.add(producer.unitId);
    }
  }
  return roles.map(role => ({
    kinds: role.kinds,
    producers: role.producers.filter(producer => {
      const id = unitIdFor(stageId, producer);
      return plannedUnits?.has(id) || selected.has(id);
    }),
  }));
}

function addressedEvidence(inputs: string, result: ProducerOutcomeDraft): string {
  return canonicalJsonDigest([inputs, result.outcome, result.end ?? null, result.produced, result.problems ?? 0]);
}

/** Reuse the ordinary unit plan and admission queue. The run identity keeps this evidence out of later plans. */
async function planAddressedCheckIn(
  orchestrator: FillOrchestrator, tx: OwnerTransaction,
  options: {
    readonly run: RunRecord; readonly at: number; readonly sourcePlan: UnitPlanRecord; readonly consumer: string;
    readonly currentPlans: ReadonlyMap<string, UnitPlanRecord>; readonly evidence: string;
  },
): Promise<{
  readonly waiting: boolean;
  readonly event?: FillProgressEvent;
  readonly result?: { readonly unitId: string; readonly generation: number; readonly outcome: string };
} | undefined> {
  const { run, at, sourcePlan, consumer, currentPlans } = options;
  const { stageId, stageUnitId: producer, scope, stagePosition } = sourcePlan;
  const key = canonicalJsonDigest([run.runId, producer, scope]);
  const stageUnitId = addressedCheckId(key, producer);
  const unitId = unitIdFor(stageId, stageUnitId);
  const existing = currentPlans.get(unitId);
  if (existing !== undefined) {
    const check = existing.addressedCheck!;
    const unit = await readUnitIn(tx, unitId);
    if (unit === null) raise(`addressed check ${unitId} has a plan but no unit`);
    const waiting = !isFinalUnitState(unit.state) && unit.state !== 'blocked';
    const by = check.by.includes(consumer) ? check.by : [...check.by, consumer].sort(byCodePoint);
    const result = waiting ? undefined : (await readProducerOutcomesIn(tx, { unitId, generation: unit.generation })).at(-1);
    const stopReason = check.stopReason ?? (waiting ? undefined
      : unit.context.retriesLeft === 0 ? `The check reached its attempt limit without supplying the required ${scope} input.`
      : `The check settled without supplying the required ${scope} input.`);
    if (by !== check.by || stopReason !== check.stopReason) await recordAddressedCheckIn(tx, unitId, unit.generation, {
      ...check, by, ...(stopReason === undefined ? {} : { stopReason }),
    });
    return { waiting, ...(result === undefined ? {} : { result }) };
  }
  const bounds = await readRunBoundsIn(tx, run.runId);
  if (bounds.maxUnits !== null && bounds.plannedUnits >= bounds.maxUnits) return undefined;
  const cache = await cacheKeyFor(orchestrator, { stageId, stageUnitId, unitId, scope, generation: 1 });
  const unit = await createUnitIn(tx, {
    unitId, runId: run.runId, product: orchestrator.product, stageId, scopeKey: stageUnitId,
    inputsDigest: cache.digest, retries: bounds.retries ?? orchestrator.limits.retries, at,
  });
  const reason = `The required ${scope} input is missing after its producer settled.`;
  const lastPosition = [...currentPlans.values()].reduce((last, plan) => plan.stageId === stageId ? Math.max(last, plan.planPosition) : last, 0);
  await recordUnitPlanIn(tx, {
    unitId, generation: unit.generation, runId: run.runId, stageId, stageUnitId, scope, stagePosition,
    planPosition: lastPosition + 1, at, cacheVersions: cache.versions, addressedCheck: { producer, by: [consumer], reason, evidence: options.evidence },
  });
  await recordRunBoundsIn(tx, { ...bounds, runId: run.runId, plannedUnits: bounds.plannedUnits + 1 });
  const event = await appendProgressIn(tx, {
    runId: run.runId, at, stage: stageId, unitId, generation: unit.generation, kind: 'unit-planned', summary: reason,
  });
  return { waiting: true, event };
}

export async function admitUnits(orchestrator: FillOrchestrator, options: { readonly runId: string }, state?: RunStateReader): Promise<AdmissionOutcome> {
  const database = orchestrator.database;
  const at = orchestrator.clock();
  const snapshot = state === undefined
    ? await readRunStateSnapshot(database, options.runId, { waitingChildren: false })
    : await state();
  const run = snapshot.run;
  if (run === null) raise(`no run ${options.runId} is recorded: a run is created before it admits anything`);
  if (run.state !== 'running') return { run, admitted: [], waitingForSlot: [], refused: [], admittedNow: 0, blockedNow: 0, checksPlanned: 0 };
  const graph = await currentGraph(orchestrator, run.runId);
  const units = snapshot.units;
  const plans = new Map(snapshot.plans.map(plan => [plan.unitId, plan]));
  const withoutPlan = units.filter((unit) => unit.state === 'planned' && !plans.has(unit.unitId));
  const candidates = units.filter((unit) => unit.state === 'planned' && plans.has(unit.unitId));
  const outcomeKey = (unitId: string, generation: number): string => JSON.stringify([unitId, generation]);
  // A sealed publication's completion record is immutable. Mutable state and generation are still read under the lock.
  const publishedOutcomes = new Map(snapshot.producerOutcomes
    .map((outcome) => [outcomeKey(outcome.unitId, outcome.generation), outcome]));
  let passStamp: string | undefined = snapshot.stamp;
  let passRun: RunRecord = run;
  let passPlans: ReadonlyMap<string, UnitPlanRecord> = plans;
  let passUnits = new Map(units.map((u) => [u.unitId, u]));
  for (const [key, outcome] of publishedOutcomes) if (!producerSucceeded(outcome.outcome)) publishedOutcomes.delete(key);
  const ordered = admissionOrder(
    candidates.map((unit) => ({ unitId: unit.unitId, stagePosition: plans.get(unit.unitId)!.stagePosition, planPosition: plans.get(unit.unitId)!.planPosition, plannedAt: plans.get(unit.unitId)!.plannedAt })),
    { at, ageingStepMs: orchestrator.limits.ageingStepMs },
  );
  const admitted: AdmittedUnit[] = [];
  const waitingForSlot: string[] = [];
  const refused: { unitId: string; code: string; reason: string }[] = withoutPlan.map((unit) => ({
    unitId: unit.unitId,
    code: 'fill-orchestrator/no-plan-row',
    reason: `fill-orchestrator: unit "${unit.unitId}" generation ${unit.generation} stands planned with no plan row, so nothing says where it stands in the plan: replan the run, which records it again`,
  }));
  // The slots the run already holds, counted once: a pass that opens a transaction per planned unit
  // costs what the plan holds, however few slots are free, and a run of a few thousand units spends
  // minutes per pass doing nothing (madarch-tzte.21.8's walk measured 27 s of a 27.6 s unit on the
  // candidates that found no slot). The count is re-read under the run's own lock inside every
  // admission, so this is an early answer and never the decision.
  let held = 0;
  let blocked = 0;
  let checksPlanned = 0;
  const heldByStage = new Map<string, number>();
  const unitsById = new Map(units.map((unit) => [unit.unitId, unit]));
  const statesByUnit = new Map(units.map((unit) => [unit.unitId, unit.state]));
  const heldByGroup = new Map<string, number>();
  const groupKey = (stageId: string, group: string): string => JSON.stringify([stageId, group]);
  for (const unit of units) {
    if (ADMITTED_STATES.includes(unit.state) || unit.state === 'retry_wait') {
      // The plan row a unit holds is what its scheduling answers from: its stage unit id and the scope the plan
      // recorded, so a stage whose dependencies follow from the plan reads them instead of a second table.
      const planRow = plans.get(unit.unitId);
      const scheduling = stageOf(orchestrator, unit.stageId).unitScheduling?.(planRow?.stageUnitId ?? unit.unitId.slice(`${unit.stageId}/`.length), planRow?.scope);
      if (scheduling !== undefined) {
        const key = groupKey(unit.stageId, scheduling.group);
        heldByGroup.set(key, (heldByGroup.get(key) ?? 0) + 1);
      }
    }
    if (!(ADMITTED_STATES as readonly string[]).includes(unit.state)) continue;
    held += 1;
    heldByStage.set(unit.stageId, (heldByStage.get(unit.stageId) ?? 0) + 1);
  }
  for (const [index, candidate] of ordered.entries()) {
    if (held >= orchestrator.limits.maxInFlight) {
      // Every slot is taken and the candidates stand in the order the run admits by: the rest of the
      // plan waits for the next pass, and the walk stops here rather than opening their transactions.
      for (const waiting of ordered.slice(index)) waitingForSlot.push(waiting.unitId);
      break;
    }
    const unit = candidates.find((one) => one.unitId === candidate.unitId)!;
    const resolved = stageConfiguration(graph, unit.stageId);
    if ((heldByStage.get(unit.stageId) ?? 0) >= resolved.concurrency) {
      // This stage holds what it may: another stage's candidate may still fit, so the walk goes on.
      waitingForSlot.push(unit.unitId);
      continue;
    }
    const stage = stageOf(orchestrator, unit.stageId);
    const scheduling = stage.unitScheduling?.(plans.get(unit.unitId)!.stageUnitId, plans.get(unit.unitId)!.scope);
    if (scheduling !== undefined) {
      const { gated } = admissionDependencies(scheduling);
      // Reject known waits in dependency order; unknown states and plugin outcomes need the locked failure check.
      let dependenciesKnown = true;
      let waiting = false;
      for (const dependency of gated) {
        const dependencyId = unitIdFor(unit.stageId, dependency);
        const state = statesByUnit.get(dependencyId);
        const previous = unitsById.get(dependencyId);
        if (state === undefined || ['failed', 'blocked', 'cancelled'].includes(state)
          || (state === 'published' && unit.stageId === 'plugin-turns'
            && (previous === undefined || !publishedOutcomes.has(outcomeKey(dependencyId, previous.generation))))) {
          dependenciesKnown = false;
          break;
        }
        if (state !== 'published') { waiting = true; break; }
      }
      const waitingForSettlement = dependenciesKnown && (scheduling.afterSettled ?? []).some(dependency => {
        const id = unitIdFor(unit.stageId, dependency);
        const state = statesByUnit.get(id);
        return plans.has(id) && state !== undefined && !isFinalUnitState(state) && state !== 'blocked';
      });
      if (waiting || waitingForSettlement || (dependenciesKnown && (heldByGroup.get(groupKey(unit.stageId, scheduling.group)) ?? 0) >= scheduling.concurrency)) {
        waitingForSlot.push(unit.unitId);
        continue;
      }
    }
    const priority = ordered.length - index;
    let admissionEvent: FillProgressEvent | undefined;
    const checkEvents: FillProgressEvent[] = [];
    const outcome = await ownTransaction(here(), orchestrator, `admitUnit(${unit.unitId}/${unit.generation})`, ['node','edge','assertion'], async (executor) => {
      // The run's own row is taken first: two admission passes of one run are serialized here, so the
      // limits are counted and the step taken under one lock and a slot can never be given twice.
      await lockFillScope(executor,run.runId);
      // The pass's own snapshot is the store while its stamp stands under this lock: a pass answers
      // its candidates' slots from what it read instead of reading the run and its every unit again
      // in each candidate's transaction (madarch-64o5.176), and carries its updated stamp across its own commits (ALX-4591).
      const unaffected = passStamp !== undefined && await storeStampIn(executor) === passStamp;
      if (!unaffected) passStamp = undefined;
      const currentRun = unaffected ? passRun : await readRunIn(executor, run.runId);
      if (currentRun?.state !== 'running') {
        passStamp = undefined;
        return { admitted: false as const, why: 'run-state' as const };
      }
      // The plan rows the scheduling answers from are re-read as one set where the pass's snapshot no longer stands (a
      // re-plan moved them): the dependencies of a unit whose scope the plan holds are only as good as that record, and
      // the groups the run already occupies are the ones its current plans name — never the replaced pass's.
      const currentPlans: ReadonlyMap<string, UnitPlanRecord> = unaffected ? passPlans : new Map((await readRunPlansIn(executor, run.runId)).map((plan) => [plan.unitId, plan] as const));
      const currentPlan: UnitPlanRecord | undefined = currentPlans.get(unit.unitId);
      const scheduling = currentPlan === undefined ? undefined : stageOf(orchestrator, unit.stageId).unitScheduling?.(currentPlan.stageUnitId, currentPlan.scope);
      let plannedCheckInTx = false;
      const blockBeforeEnqueue = async (reason: string) => {
        // Planned units cannot block directly: admit without enqueueing, then take the ordinary block step.
        const admitted = await advanceUnitIn(executor, { unitId: unit.unitId, event: { type: 'admit', at, generation: unit.generation } });
        if (!admitted.ok) { passStamp = undefined; return { admitted: false as const, why: 'refused' as const, refusal: admitted.refusal }; }
        const stopped = await advanceUnitIn(executor, { unitId: unit.unitId, event: { type: 'block', at, generation: unit.generation, fence: unit.context.fence, reason } });
        if (!stopped.ok) { passStamp = undefined; return { admitted: false as const, why: 'refused' as const, refusal: stopped.refusal }; }
        admissionEvent = await appendProgressIn(executor, { runId: run.runId, at, stage: unit.stageId, unitId: unit.unitId, generation: unit.generation, kind: 'unit-blocked', summary: reason });
        if (unaffected && !plannedCheckInTx) {
          passUnits.set(unit.unitId, stopped.record);
          passStamp = await storeStampIn(executor);
        } else {
          passStamp = undefined;
        }
        return { admitted: false as const, why: 'dependency-failed' as const, reason };
      };
      if (scheduling !== undefined && scheduling.reuseAcrossRuns === false) {
        // A unit its stage does not carry between runs is the run's barrier: its dependencies are the roots of THIS
        // run's plan or the published generations it recorded as inherited, answered by their recorded completion.
        const checks = [...currentPlans.values()].filter(plan => plan.stageId === unit.stageId && plan.addressedCheck !== undefined);
        const readiness = await barrierReadinessIn(executor, {
          runId: run.runId, stageId: unit.stageId, roots: [...scheduling.after, ...checks.map(plan => plan.stageUnitId)],
        });
        if (readiness.state === 'waiting') return { admitted: false as const, why: 'dependencies' as const };
        // The generations the barrier confirmed are recorded with its own row: the sweep reads them back to tell when a
        // root moved on to another generation, which is work this answer never covered.
        if (readiness.state === 'ready') await recordConfirmedRootsIn(executor, { unitId: unit.unitId, generation: unit.generation, roots: readiness.roots });
        if (readiness.state === 'blocked') return await blockBeforeEnqueue(readiness.reason);
      } else if (scheduling !== undefined) {
        const roles = await plannedParentRolesIn(executor, run.runId, unit.stageId, scheduling.requiredParents ?? [], currentPlans);
        const { strict, parents, gated } = admissionDependencies({ ...scheduling, requiredParents: roles });
        let failedParent: string | undefined;
        const parentOutcomes = new Map<string, { unitId: string; generation: number; outcome: string }>();
        const checkable = new Map<string, { unit: UnitRecord; result: ProducerOutcomeDraft }>();
        for (const dependency of gated) {
          const dependencyId = unitIdFor(unit.stageId, dependency);
          const previous=await readUnitIn(executor,dependencyId);
          const state=previous?.state;
          const generation=previous?.generation??0;
          const cached = state === 'published' ? publishedOutcomes.get(outcomeKey(dependencyId, generation)) : undefined;
          const latest = cached ?? (state === 'published'
            ? (await readProducerOutcomesIn(executor, { unitId: dependencyId, generation })).at(-1) : undefined);
          // The ordinary dependency answers an outcome: a partial turn that published its facts is a `completed` one, and
          // its dependants run (owner's rule, 2026-11-15). Only the finalizing barrier and a deferred replay read the
          // completion's terminal state, where a partial answer is not enough.
          const parent = parents.has(dependency);
          const failed = state === 'failed' || state === 'blocked' || state === 'cancelled'
            || (state === 'published' && unit.stageId === 'plugin-turns'
              && (latest === undefined || (!producerSucceeded(latest.outcome) && !(parent && !strict.has(dependency) && latest.outcome === 'abstained'))));
          const outcome = latest?.outcome ?? state ?? 'unknown';
          const originalOutcome = latest?.sourceOutcome ?? latest?.outcome;
          if (parent && previous !== null && latest !== undefined && !failed
            && (!producerClean(latest) || originalOutcome === 'completed' || originalOutcome === 'unchanged')) {
            checkable.set(dependency, { unit: previous, result: { ...latest, outcome: originalOutcome ?? latest.outcome } });
          }
          if (parent && (failed || (state === 'published' && latest !== undefined))) {
            parentOutcomes.set(dependency, { unitId: dependencyId, generation, outcome });
          }
          if (failed) {
            const reason = producerBlockReason(dependencyId, generation, outcome);
            if (strict.has(dependency)) return await blockBeforeEnqueue(reason);
            failedParent ??= reason;
            continue;
          }
          if (state !== 'published') return { admitted: false as const, why: 'dependencies' as const };
        }
        for (const dependency of scheduling.afterSettled ?? []) {
          const dependencyId = unitIdFor(unit.stageId, dependency);
          if (!currentPlans.has(dependencyId)) continue;
          const previous = await readUnitIn(executor, dependencyId);
          if (previous === null || (!isFinalUnitState(previous.state) && previous.state !== 'blocked')) return { admitted: false as const, why: 'dependencies' as const };
        }
        for (const parent of roles) {
          if (parent.producers.length === 0) continue;
          const found = await (stage.requiredParentAvailable?.(executor, parent.kinds) ?? activeParentExistsIn(executor, parent.kinds));
          if (found) continue;
          const checks = [];
          for (const producer of parent.producers) {
            const eligible = checkable.get(producer);
            if (eligible === undefined || unit.stageId !== 'plugin-turns' || currentPlan === undefined
              || addressedCheckProducer(currentPlan.stageUnitId) !== currentPlan.stageUnitId) continue;
            const { unit: previous, result } = eligible;
            const sourcePlan = currentPlans.get(previous.unitId) ?? await unitPlanIn(executor, previous.unitId, previous.generation);
            if (sourcePlan === null) continue;
            const answer = await planAddressedCheckIn(orchestrator, executor, {
              run, at, sourcePlan, consumer: currentPlan.stageUnitId.split('#')[0]!, currentPlans, evidence: addressedEvidence(previous.inputsDigest, result),
            });
            if (answer === undefined) continue;
            plannedCheckInTx = true;
            passStamp = undefined;
            if (answer.event !== undefined) checkEvents.push(answer.event);
            checks.push(answer);
          }
          if (checks.some(check => check.waiting)) return { admitted: false as const, why: 'dependencies' as const };
          const causal = parent.producers.flatMap(producer => {
            const outcome = parentOutcomes.get(producer);
            return outcome === undefined ? [] : [outcome];
          });
          return await blockBeforeEnqueue(missingParentReason(parent.kinds, [...causal, ...checks.flatMap(check => check.result ?? [])]));
        }
        if (failedParent !== undefined) return await blockBeforeEnqueue(failedParent);
      }
      const states = unaffected ? [...passUnits.values()] : await readRunUnitsIn(executor, run.runId);
      if (!unaffected && !plannedCheckInTx) {
        passRun = currentRun;
        passPlans = currentPlans;
        passUnits = new Map(states.map((row) => [row.unitId, row]));
      }
      if (scheduling !== undefined) {
        const stage = stageOf(orchestrator, unit.stageId);
        const groupInFlight = states.filter((row) => row.stageId === unit.stageId && (ADMITTED_STATES.includes(row.state) || row.state === 'retry_wait')
          && stage.unitScheduling?.(currentPlans.get(row.unitId)?.stageUnitId ?? row.unitId.slice(`${unit.stageId}/`.length), currentPlans.get(row.unitId)?.scope)?.group === scheduling.group).length;
        if (groupInFlight >= scheduling.concurrency) {
          if (!plannedCheckInTx) passStamp = await storeStampIn(executor);
          return { admitted: false as const, why: 'producer-slots' as const };
        }
      }
      const inFlight = states.filter((row) => ADMITTED_STATES.includes(row.state)).length;
      const stageInFlight = states.filter((row) => row.stageId === unit.stageId && ADMITTED_STATES.includes(row.state)).length;
      if (inFlight >= orchestrator.limits.maxInFlight) {
        if (!plannedCheckInTx) passStamp = await storeStampIn(executor);
        return { admitted: false as const, why: 'run-slots' as const };
      }
      if (stageInFlight >= resolved.concurrency) {
        if (!plannedCheckInTx) passStamp = await storeStampIn(executor);
        return { admitted: false as const, why: 'stage-slots' as const };
      }
      const step = await advanceUnitIn(executor, { unitId: unit.unitId, event: { type: 'admit', at, generation: unit.generation } });
      if (!step.ok) {
        passStamp = undefined;
        return { admitted: false as const, why: 'refused' as const, refusal: step.refusal };
      }
      const enqueued = await orchestrator.queue.enqueue({
        queue: orchestrator.queueName,
        data: { unitId: unit.unitId, generation: unit.generation },
        priority,
        singletonKey: unit.unitId,
        transaction: executor,
      });
      const jobId = enqueued.created ? enqueued.id : null;
      admissionEvent = await appendProgressIn(executor, { runId: run.runId, at, stage: unit.stageId, unitId: unit.unitId, generation: unit.generation, kind: 'unit-admitted', summary: `admitted ${unit.unitId} at priority ${priority}${jobId === null ? ' (its job was already queued)' : ''}` });
      if (!plannedCheckInTx) {
        passUnits.set(unit.unitId, step.record);
        passStamp = await storeStampIn(executor);
      }
      return { admitted: true as const, jobId };
    });
    for (const event of checkEvents) await orchestrator.sink?.(event);
    checksPlanned += checkEvents.length;
    if (admissionEvent !== undefined) await orchestrator.sink?.(admissionEvent);
    if (!outcome.admitted) {
      if (outcome.why === 'refused') refused.push({ unitId: unit.unitId, code: outcome.refusal.code, reason: outcome.refusal.reason });
      else if (outcome.why === 'dependency-failed') {
        // The block and its event committed together: the unit stands blocked, and this pass's own view of the run's
        // units says so. A dependant of that unit would otherwise wait for a producer that is blocked and never
        // publishes, and the run would hold itself open with nothing able to move it (ALX-2118).
        statesByUnit.set(unit.unitId, 'blocked');
        blocked += 1;
      }
      else waitingForSlot.push(unit.unitId);
      continue;
    }
    held += 1;
    heldByStage.set(unit.stageId, (heldByStage.get(unit.stageId) ?? 0) + 1);
    statesByUnit.set(unit.unitId, 'ready');
    if (scheduling !== undefined) {
      const key = groupKey(unit.stageId, scheduling.group);
      heldByGroup.set(key, (heldByGroup.get(key) ?? 0) + 1);
    }
    admitted.push({ unitId: unit.unitId, generation: unit.generation, stageId: unit.stageId, priority, jobId: outcome.jobId });

  }
  return { run, admitted, waitingForSlot, refused, admittedNow: admitted.length, blockedNow: blocked, checksPlanned };
}


// ---------------------------------------------------------------------------------------------
// The sweeps: what time, an expired lease and a settled join ask for
// ---------------------------------------------------------------------------------------------

/** Why a unit was sent away from an attempt and what the sweep did with it. */
interface SweptUnit {
  readonly unitId: string;
  readonly outcome: 'woken' | 'wake-refused' | 'retried' | 'failed' | 'join-enqueued' | 'join-failed' | 'requeued';
  readonly reason: string;
}

/** What one sweep did. */
interface SweepOutcome {
  readonly swept: readonly SweptUnit[];
  /** Every named step the sweep asked the machine for and the machine refused, so nothing here is dropped in silence. */
  readonly refused: readonly UnitRefusal[];
}

/** The cause a waking retry names: the transition that wakes a wait does not read it, and the journal keeps what it says. */
function wakingCause(_unit: UnitRecord): UnitRetryCause {
  return 'transient-failure';
}

/**
 * Sweeps the run's units for what only time can tell: a retry whose wait is
 * over becomes runnable again, an attempt whose lease lapsed is retried or
 * fails for good, and a waiting parent whose children settled gets its join
 * enqueued. Nothing here sleeps and nothing reads a clock of its own: every
 * moment comes from `orchestrator.clock()`.
 */
export async function sweepUnits(orchestrator: FillOrchestrator, options: { readonly runId: string }, state?: RunStateReader): Promise<SweepOutcome> {
  const database = orchestrator.database;
  const at = orchestrator.clock();
  const swept: SweptUnit[] = [];
  const refused: UnitRefusal[] = [];
  const snapshot = state === undefined ? await readRunStateSnapshot(database, options.runId) : await state();
  const { run, units } = snapshot;
  if (run === null) raise(`no run ${options.runId} is recorded`);
  if (run.state !== 'running' && run.state !== 'pausing') return { swept, refused };

  for (const unit of units) {
    if (unit.state === 'retry_wait' && unit.context.retryAt !== null && unit.context.retryAt <= at) {
      const step = await advanceUnitWithProgress(orchestrator, {
        unitId: unit.unitId,
        event: { type: 'retry', at, generation: unit.generation, cause: wakingCause(unit), retryAt: unit.context.retryAt, fence: null },
      }, { runId: run.runId, at, stage: unit.stageId, unitId: unit.unitId, generation: unit.generation, kind: 'unit-retried', summary: `${unit.unitId} waits no longer; its retry is runnable again` }, tx => orchestrator.queue.enqueue({ queue: orchestrator.queueName, data: { unitId: unit.unitId, generation: unit.generation }, singletonKey: unit.unitId, transaction: tx }));
      if (!step.ok) {
        // The machine refused to wake it: the pass changed nothing here, and saying so keeps a host from
        // spending its passes on a state it cannot move.
        swept.push({ unitId: unit.unitId, outcome: 'wake-refused', reason: step.refusal.reason });
        continue;
      }
      swept.push({ unitId: unit.unitId, outcome: 'woken', reason: `its wait ended at ${readableTime(unit.context.retryAt)}` });
      continue;
    }
    if (unit.state === 'ready') {
      // A unit standing `ready` is one a worker is waiting to be handed, and every
      // way its job can be lost leaves it there: a worker killed between the claim
      // and the lease, whose abandoned claim the queue's own maintenance settles —
      // which frees the unit's singleton key and leaves nothing for a worker to
      // claim — and an enqueue that never happened because the step that asked for
      // it was taken and the effect was not (a retry wake, a join, an unblock). The
      // run offers the job again, and the offer is idempotent: while an unfinished
      // job carries the unit's key the queue creates nothing, so a job that is
      // still queued or still claimed is left exactly as it stands. That is what
      // makes the offer safe to make on every pass, without a record of what was
      // lost.
      let offeredEvent: FillProgressEvent | undefined;
      const offered = await writeOrchestration(database, async tx => {
        await lockFillScope(tx, run.runId);
        const unaffected = await lockRunSnapshotIn(tx, snapshot);
        const current = unaffected ? unit : await readUnitIn(tx, unit.unitId);
        if (current?.state !== 'ready' || current.generation !== unit.generation) return { created: false };
        const offered = await orchestrator.queue.enqueue({ queue: orchestrator.queueName, data: { unitId: unit.unitId, generation: unit.generation }, singletonKey: unit.unitId, transaction: tx });
        if (offered.created) offeredEvent = await appendProgressIn(tx, { runId: run.runId, at, stage: unit.stageId, unitId: unit.unitId, generation: unit.generation, kind: 'unit-requeued', summary: `${unit.unitId} stands ready and the queue held no unfinished job for it; the run offers it again` });
        return offered;
      });
      if (offeredEvent !== undefined) await orchestrator.sink?.(offeredEvent);
      if (offered.created) swept.push({ unitId: unit.unitId, outcome: 'requeued', reason: 'the unit stands ready and the queue held no unfinished job for it' });
      continue;
    }
    if (unit.state === 'waiting_children') {
      const states = snapshot.waitingChildStates?.get(unit.unitId) ?? [];
      if (!joinMaySettle(states, orchestrator.limits.failedChildPolicy)) continue;
      const joined = await settleJoin(orchestrator, { unit, runId: run.runId, at });
      if (joined !== null) swept.push(joined);
      continue;
    }
    if (unit.state === 'running') {
      // A unit standing `running` with no unfinished job holding its key has no attempt in flight: the worker
      // that started it is gone and the queue's own maintenance settled its claim, so nothing will finish the
      // attempt and no step of the machine can leave the state it left behind. The sweep ends it the way a
      // lapsed lease is ended — its retry, or its failure when no retry is left (madarch-vmx9).
      const ended = await endEndedAttempt(orchestrator, { unit, at, reason: 'its attempt ended with no state and no claim of it in the queue' });
      if (ended.swept !== null) swept.push(ended.swept);
    }
  }
  return { swept, refused };
}

/**
 * What a child of a split says when it ends without publishing: its generation failed, was cancelled or replaced,
 * or stands `blocked`. A blocked child is settled too — it waits for a resolution that will not come from the split
 * — and a parent that kept waiting for it would hold the run open with nothing able to move it (madarch-47vw.8).
 */
function childEndedWithoutPublishing(state: UnitState | null): boolean {
  return state === null || state === 'failed' || state === 'cancelled' || state === 'stale' || state === 'blocked';
}

function joinMaySettle(states: readonly (UnitState | null)[], policy: UnitFailedChildPolicy): boolean {
  return states.length > 0 && (states.every(state => state === 'published' || childEndedWithoutPublishing(state))
    || (policy === 'propagate' && states.some(childEndedWithoutPublishing)));
}

/**
 * Settles one waiting parent: with the run's policy for a failed child, a
 * propagated failure fails the parent with it, an accepted partial or a fully
 * published and fresh child set joins and enqueues the parent's next attempt,
 * and anything else leaves the parent waiting. Answers what it did, or null when
 * the children are still running.
 */
async function settleJoin(
  orchestrator: FillOrchestrator,
  request: { readonly unit: UnitRecord; readonly runId: string; readonly at: number },
): Promise<SweptUnit | null> {
  const database = orchestrator.database;
  const { unit, at } = request;
  let stored: FillProgressEvent | undefined;
  const result = await writeOrchestration(database, async tx => {
    await lockFillScope(tx, request.runId);
    const current = await readUnitIn(tx, unit.unitId);
    if (current?.state !== 'waiting_children' || current.generation !== unit.generation) return null;
    const sealed = await readSealedChildrenIn(tx, unit.unitId, unit.generation);
    const records: (UnitRecord | null)[] = [];
    for (const child of sealed) records.push(await readUnitGenerationIn(tx, child.unitId, child.generation));
    const policy = orchestrator.limits.failedChildPolicy;
    const states = records.map(record => record?.state ?? null);
    if (!joinMaySettle(states, policy)) return null;
    const failedChild = states.some(childEndedWithoutPublishing);
    const propagate = failedChild && policy === 'propagate';
    const children: UnitChildOutcome[] = [];
    const blockedChildren: string[] = [];
    for (const [index, { unitId, generation }] of sealed.entries()) {
      const record = records[index];
      const failed = childEndedWithoutPublishing(record?.state ?? null);
      let fresh = false;
      // A partial completion that published is still a published answer here. A partitioned
      // plugin join accounts for the partial completion when it builds the parent's outcome.
      if (!propagate && record?.state === 'published') {
        const plan = await unitPlanIn(tx, unitId, generation);
        fresh = plan !== null && await movedRead(orchestrator, record, plan, tx) === null;
      }
      if (record?.state === 'blocked') blockedChildren.push(`${unitId} (generation ${String(generation)})`);
      children.push({ unitId, generation, published: record?.state === 'published', failed, fresh });
    }
    const allSettled = children.every(child => child.failed || (child.published && child.fresh));
    // The reason a blocked child gives the parent: it will not publish until someone resolves it, so the parent is
    // never left waiting on it.
    const blockedBy = `a child it waits for is blocked (${blockedChildren.sort(byCodePoint).join(', ')}) and will not publish until it is resolved`;
    let event: UnitAdvanceEvent;
    let progress: ProgressDraft;
    let outcome: SweptUnit;
    if (propagate) {
      event = { type: 'fail', at, generation: unit.generation, fence: current.context.fence, cause: 'child-failed' };
      progress = { runId: request.runId, at, stage: unit.stageId, unitId: unit.unitId, generation: unit.generation, kind: 'unit-failed', summary: `${unit.unitId} failed: ${blockedChildren.length > 0 ? blockedBy : 'a child it waits for failed'} and the run propagates it` };
      outcome = { unitId: unit.unitId, outcome: 'join-failed', reason: blockedChildren.length > 0 ? blockedBy : 'a child failed and the policy propagates it' };
    } else if (!allSettled) return null;
    else if (failedChild && policy === 'block') {
      event = { type: 'block', at, generation: unit.generation, fence: current.context.fence, reason: `${blockedChildren.length > 0 ? 'child-blocked' : 'child-failed'}: ${children.filter(child => child.failed).map(child => `${child.unitId} (generation ${String(child.generation)})`).sort(byCodePoint).join(', ')}` };
      progress = { runId: request.runId, at, stage: unit.stageId, unitId: unit.unitId, generation: unit.generation, kind: 'unit-blocked', summary: `${unit.unitId} waits for a resolution: ${blockedChildren.length > 0 ? blockedBy : 'a child failed'}` };
      outcome = { unitId: unit.unitId, outcome: 'join-failed', reason: blockedChildren.length > 0 ? blockedBy : 'a child failed and the policy blocks' };
    } else {
      event = { type: 'join', at, generation: unit.generation, children, failedChildPolicy: policy };
      progress = { runId: request.runId, at, stage: unit.stageId, unitId: unit.unitId, generation: unit.generation, kind: 'unit-joined', summary: `${unit.unitId} joins ${children.length} children and resumes` };
      outcome = { unitId: unit.unitId, outcome: 'join-enqueued', reason: `${children.length} children settled` };
    }
    const step = await advanceUnitIn(tx, { unitId: unit.unitId, event });
    if (!step.ok) return null;
    if (outcome.outcome === 'join-enqueued') await orchestrator.queue.enqueue({ queue: orchestrator.queueName, data: { unitId: unit.unitId, generation: unit.generation }, singletonKey: unit.unitId, transaction: tx });
    stored = await appendProgressIn(tx, progress);
    return outcome;
  });
  if (stored !== undefined) await orchestrator.sink?.(stored);
  return result;
}

// ---------------------------------------------------------------------------------------------
// One attempt: lease, run, draft, validate, publish, or split and wait
// ---------------------------------------------------------------------------------------------

/** What one worker's attempt ended with. */
type WorkResult =
  | 'published' | 'replayed' | 'split' | 'blocked' | 'retried' | 'failed' | 'cancelled'
  | 'nothing-to-do' | 'refused';

/** What `workOnce` answered. */
interface WorkOutcome {
  /** True when a job was claimed and looked at; false when the queue had none. */
  readonly claimed: boolean;
  readonly unitId?: string;
  readonly generation?: number;
  readonly result?: WorkResult;
  readonly summary?: string;
  readonly refusal?: { readonly code: string; readonly reason: string };
  /** What the worker did with its job. */
  readonly job?: 'completed' | 'failed' | 'none';
}

/**
 * Claims one job and follows its unit as far as this attempt goes: lease, run
 * the stage, record the draft, validate it and publish it; or seal the children
 * of a split and wait; or block. Every step is a named transition of the unit
 * machine, taken under the generation and the fencing token this attempt holds,
 * and the effects it returned are performed after the state is committed. The
 * queue's settlement lands in the publication's own transaction where there is
 * one, so one publication is one short transaction of the owner.
 */
export async function workOnce(orchestrator: FillOrchestrator, options: { readonly worker: string }): Promise<WorkOutcome> {
  const database = orchestrator.database;
  const claimed = await withSpan('attempt.read', { 'madarch.phase': 'claim' }, async () => await orchestrator.queue.claim<{ unitId: string; generation: number }>({ queue: orchestrator.queueName, limit: 1 }));
  const job = claimed[0];
  if (job === undefined) return { claimed: false, job: 'none' };
  const data = job.data;
  if (data === null || typeof data !== 'object' || typeof data.unitId !== 'string' || !Number.isInteger(data.generation)) {
    await orchestrator.queue.complete(orchestrator.queueName, job, { reason: 'the job carries no unit identity' });
    return { claimed: true, result: 'refused', refusal: { code: 'fill-orchestrator/job-malformed', reason: `fill-orchestrator: the claimed job ${job.id} carries ${JSON.stringify(data)}, which names no unit generation` }, job: 'completed' };
  }
  const unit = await withSpan('attempt.read', { 'madarch.unit': data.unitId, 'madarch.generation': data.generation }, async () => await readUnit(database, data.unitId));
  if (unit === null) {
    await orchestrator.queue.complete(orchestrator.queueName, job, { reason: 'no such unit' });
    return { claimed: true, unitId: data.unitId, generation: data.generation, result: 'nothing-to-do', summary: 'the unit is not recorded', job: 'completed' };
  }
  if (unit.generation !== data.generation) {
    const stored = await writeOrchestration(database, async tx => {
      await lockFillScope(tx, unit.runId);
      const current = await readUnitIn(tx, unit.unitId);
      if (current?.generation === data.generation) return undefined;
      await orchestrator.queue.complete(orchestrator.queueName, job, { reason: 'the generation was replaced' }, tx);
      return await appendProgressIn(tx, { runId: unit.runId, at: orchestrator.clock(), stage: unit.stageId, unitId: unit.unitId, generation: data.generation, kind: 'unit-stale', summary: `job for generation ${data.generation} of ${unit.unitId} found generation ${current?.generation ?? unit.generation} in force` });
    });
    if (stored !== undefined) await orchestrator.sink?.(stored);
    return { claimed: true, unitId: unit.unitId, generation: data.generation, result: 'nothing-to-do', summary: `generation ${data.generation} was replaced by ${unit.generation}`, job: 'completed' };
  }
  const at = orchestrator.clock();
  if (unit.state === 'retry_wait') {
    // The job's own start time is the wait's end; the machine's guard judges the moment, so a claim that
    // arrives early waits for the next one rather than running.
    const step = await advanceUnitWithProgress(orchestrator, { unitId: unit.unitId, event: { type: 'retry', at, generation: unit.generation, cause: wakingCause(unit), retryAt: unit.context.retryAt, fence: null } }, { runId: unit.runId, at, stage: unit.stageId, unitId: unit.unitId, generation: unit.generation, kind: 'unit-retried', summary: `${unit.unitId} is runnable again` });
    if (!step.ok) {
      // The machine refuses to wake a wait that has not ended, and the job is settled here rather than
      // handed back: the scheduler's own sweep enqueues it again the moment the wait is over, and saying
      // the same thing once is what keeps a claim that arrives early from spinning the run.
      const retryAt = unit.context.retryAt ?? at;
      await orchestrator.queue.complete(orchestrator.queueName, job, { reason: 'the retry wait has not elapsed' });
      return { claimed: true, unitId: unit.unitId, generation: unit.generation, result: 'retried', summary: `the wait ends at ${readableTime(retryAt)}; the run's own sweep enqueues it then`, refusal: { code: step.refusal.code, reason: step.refusal.reason }, job: 'completed' };
    }

    return await attemptUnit(orchestrator, { worker: options.worker, job, unit: step.record });
  }
  if (unit.state === 'ready') return await attemptUnit(orchestrator, { worker: options.worker, job, unit });
  if (unit.state === 'waiting_children') {
    const snapshot = await readRunStateSnapshot(database, unit.runId);
    const states = snapshot.waitingChildStates?.get(unit.unitId) ?? [];
    const settled = joinMaySettle(states, orchestrator.limits.failedChildPolicy)
      ? await settleJoin(orchestrator, { unit, runId: unit.runId, at }) : null;
    await orchestrator.queue.complete(orchestrator.queueName, job, { reason: settled?.reason ?? 'the children are still running' });
    return {
      claimed: true, unitId: unit.unitId, generation: unit.generation,
      result: settled === null ? 'nothing-to-do' : settled.outcome === 'join-enqueued' ? 'retried' : 'failed',
      summary: settled?.reason ?? 'the children are still running', job: 'completed',
    };
  }
  // Every other state means the job is late: the unit is not waiting for a worker.
  await orchestrator.queue.complete(orchestrator.queueName, job, { reason: `the unit is ${unit.state}` });
  return { claimed: true, unitId: unit.unitId, generation: unit.generation, result: 'nothing-to-do', summary: `the unit is ${unit.state}`, job: 'completed' };
}

/**
 * Ends one attempt the unit machine refused a step of: the unit stands where another
 * actor put it — in practice the run's own sweep, which retried a lease that lapsed
 * under this worker while it was still running — and the claim this worker holds is
 * the unit's singleton key in the queue. Leaving that claim unsettled is a run that
 * cannot settle: the sweep's retry enqueue and every later offer the run makes for
 * the unit are answered "nothing created" while the claim stands, so the unit rests
 * with no job a worker can claim and the only thing that frees the key is the
 * queue's own real-time lease. The claim is completed with the machine's own words,
 * which is what the publication's refusal already did, and the run keeps the refusal
 * as its own durable event: a reader sees the step, the reason and what became of
 * the claim. A claim the queue no longer holds is the queue's own maintenance's, and
 * the event says so rather than settling it twice.
 */
async function refusedStep(
  orchestrator: FillOrchestrator,
  request: {
    readonly unit: UnitRecord;
    readonly step: AttemptStep;
    readonly job: ClaimedJob<{ readonly unitId: string; readonly generation: number }>;
    readonly refusal: { readonly code: string; readonly reason: string };
  },
): Promise<WorkOutcome> {
  const unit = request.unit;
  let stored: FillProgressEvent | undefined;
  const settled = await writeOrchestration(orchestrator.database, async tx => {
    await lockFillScope(tx, unit.runId);
    const settled = await orchestrator.queue.complete(orchestrator.queueName, request.job, { reason: request.refusal.reason }, tx);
  stored = await appendProgressIn(tx, {
    runId: unit.runId,
    at: orchestrator.clock(),
    stage: unit.stageId,
    unitId: unit.unitId,
    generation: unit.generation,
    kind: 'unit-refused',
    summary: settled
      ? `${unit.unitId} stopped after the machine refused ${request.step}: ${request.refusal.reason}. Its claim is settled, so the unit's place in the queue is the run's to offer again`
      : `${unit.unitId} stopped after the machine refused ${request.step}: ${request.refusal.reason}. The queue no longer held its claim, so the queue's own maintenance owns it`,
  });
    return settled;
  });
  if (stored !== undefined) await orchestrator.sink?.(stored);
  return { claimed: true, unitId: unit.unitId, generation: unit.generation, result: 'refused', refusal: request.refusal, job: settled ? 'completed' : 'none' };
}

/** The named steps one attempt takes, as the events the machine knows them by. */
type AttemptStep = 'block' | 'wait-for-children';

/** One named step of an attempt: the record the machine answered with, or the settled attempt its refusal ended in. */
type AttemptResult = { readonly ok: true; readonly record: UnitRecord } | { readonly ok: false; readonly outcome: WorkOutcome };

/**
 * Takes one named step of an attempt. A refusal is not an attempt that ends by itself:
 * it settles the claim (see `refusedStep`), which is why every step of an attempt goes
 * through here rather than through the store's `advanceUnit` — a step that is refused
 * and left unsettled holds the unit's singleton key, and no test can tell one such site
 * from another.
 */
async function takeAttemptStep(
  orchestrator: FillOrchestrator,
  request: { readonly unit: UnitRecord; readonly step: AttemptStep; readonly job: ClaimedJob<{ readonly unitId: string; readonly generation: number }>; readonly event: UnitAdvanceEvent; readonly progress: ProgressDraft },
): Promise<AttemptResult> {
  const step = await advanceUnitWithProgress(orchestrator, { unitId: request.unit.unitId, event: request.event }, request.progress, tx => orchestrator.queue.complete(orchestrator.queueName, request.job, { reason: request.progress.summary }, tx));
  if (step.ok) return { ok: true, record: step.record };
  return { ok: false, outcome: await refusedStep(orchestrator, { unit: request.unit, step: request.step, job: request.job, refusal: step.refusal }) };
}

/**
 * Runs one attempt of a ready unit inside the unit's span: the phases below it
 * (execute and complete) are its children, and the result the
 * attempt ended with is the span's own attribute, so the trace says what the
 * unit did without a second record.
 */
async function attemptUnit(
  orchestrator: FillOrchestrator,
  request: { readonly worker: string; readonly job: ClaimedJob<{ unitId: string; generation: number }>; readonly unit: UnitRecord },
): Promise<WorkOutcome> {
  return await withSpan('fill.unit', {
    'madarch.unit': request.unit.unitId,
    'madarch.stage': request.unit.stageId,
    'madarch.generation': request.unit.generation,
    'madarch.attempt': request.unit.context.attempt,
  }, async (span) => {
    const outcome = await attemptUnitPhases(orchestrator, request);
    span.setAttribute('madarch.outcome', outcome.result ?? 'none');
    span.setAttribute('madarch.retriesLeft', request.unit.context.retriesLeft);
    if (outcome.summary !== undefined) span.setAttribute('madarch.reason', outcome.summary);
    if (outcome.refusal !== undefined) span.setAttribute('madarch.refusal', outcome.refusal.reason);
    return outcome;
  });
}

type StageThrow =
  | { readonly kind: 'blocked'; readonly reason: string }
  | { readonly kind: 'bound'; readonly bound: string; readonly message: string }
  | { readonly kind: 'contract'; readonly code: string; readonly message: string }
  | { readonly kind: 'closure'; readonly code: string; readonly message: string }
  | { readonly kind: 'stale'; readonly message: string }
  | { readonly kind: 'raised'; readonly thrown: unknown; readonly text: string };

/** Only this boundary reads a stage's thrown value; its callers use the classified strings. */
function classifyStageThrow(thrown: unknown): StageThrow {
  try {
    if (thrown instanceof ContractRefusal) {
      const code: unknown = thrown.cause;
      const message: unknown = thrown.message;
      if (typeof code === 'string' && typeof message === 'string') return { kind: 'contract', code, message };
    } else if (thrown instanceof ClosureRefusal) {
      const code: unknown = thrown.code;
      const message: unknown = thrown.message;
      if (code === 'plugin-tool' && typeof message === 'string') return { kind: 'blocked', reason: message };
      // The interpreter pin and a malformed closure, contract or manifest refuse every attempt alike: the unit
      // fails with that refusal named, and no retry is spent on work that cannot answer differently (ALX-4384).
      if (typeof code === 'string' && typeof message === 'string' && PERMANENT_CLOSURE_REFUSALS.has(code)) return { kind: 'closure', code, message };
    } else if (thrown instanceof UnitBoundStop) {
      const bound: unknown = thrown.bound;
      const message: unknown = thrown.message;
      if (typeof bound === 'string' && typeof message === 'string') return { kind: 'bound', bound, message };
    } else if (thrown instanceof AttemptStaleError) {
      const message: unknown = thrown.message;
      if (typeof message === 'string') return { kind: 'stale', message };
    }
  } catch {
    // A hostile prototype or getter is an ordinary stage failure, not a replacement error.
  }
  return { kind: 'raised', thrown, text: errorText(thrown) };
}

/** One attempt's phases, each its own span, under the unit's span. */
async function attemptUnitPhases(
  orchestrator: FillOrchestrator,
  request: { readonly worker: string; readonly job: ClaimedJob<{ unitId: string; generation: number }>; readonly unit: UnitRecord },
): Promise<WorkOutcome> {
  const database = orchestrator.database;
  const unit = request.unit;
  const stage = stageOf(orchestrator, unit.stageId);
  let plan!: UnitPlanRecord;
  let inapplicableParentKinds: readonly string[] | undefined;
  const at = orchestrator.clock();
  // The queue's own answer first, before this attempt takes anything: a claim the queue already handed to
  // another worker must not leave a lease, a start or a spent retry behind it.
  if (!(await orchestrator.queue.heartbeat(orchestrator.queueName, request.job))) {
    return await claimLapsed(orchestrator, unit, request.job, `before attempt ${unit.context.attempt + 1} ran, so the attempt spends nothing`);
  }
  const fence=request.job.attempt;
  let startEvents: readonly FillProgressEvent[] = [];
  const started = await writeOrchestration(database, async tx => {
    try {
      return await fencedAttemptStart(orchestrator.queue, request.job, tx, async () => {
        await lockFillScope(tx, unit.runId);
        const step = await advanceUnitIn(tx, { unitId: unit.unitId, event: { type: 'start', at, generation: unit.generation, fence }, trackChangeHistory: true });
        if (step.ok) {
          const recorded = await unitPlanIn(tx, unit.unitId, unit.generation);
          if (recorded === null) raise(`no plan for ${unit.unitId}/${unit.generation}`);
          plan = recorded;
          const roles = stage.unitScheduling?.(plan.stageUnitId, plan.scope)?.requiredParents;
          if (roles !== undefined && roles.length > 0) {
            // Recheck against the pinned graph on each attempt, including a retry after the first job was lost.
            for (const role of await plannedParentRolesIn(tx, unit.runId, unit.stageId, roles)) {
              if (role.producers.length > 0) continue;
              const found = await (stage.requiredParentAvailable?.(tx, role.kinds) ?? activeParentExistsIn(tx, role.kinds));
              if (!found) {
                inapplicableParentKinds = role.kinds;
                break;
              }
            }
          }
          startEvents = await appendProgressBatchIn(tx, [
            { runId: unit.runId, at, stage: unit.stageId, unitId: unit.unitId, generation: unit.generation, kind: 'unit-started', summary: `${unit.unitId} runs queue attempt ${request.job.attempt} for ${request.worker} under fence ${fence}` },
          ]);
        }
        return step;
      });
    } catch (error) {
      if (error instanceof AttemptStaleError) return error;
      throw error;
    }
  });
  if (started instanceof AttemptStaleError) return await claimLapsed(orchestrator, unit, request.job, started.message);
  if (!started.ok) {
    await orchestrator.queue.complete(orchestrator.queueName, request.job, { reason: `the start was refused: ${started.refusal.reason}` });
    return { claimed: true, unitId: unit.unitId, generation: unit.generation, result: 'refused', refusal: { code: started.refusal.code, reason: started.refusal.reason }, job: 'completed' };
  }
  const controller = new AbortController();
  let heartbeatFailure: { error: unknown } | undefined;
  let touching: Promise<void> | undefined;
  const touch = setInterval(() => {
    if (touching !== undefined) return;
    touching = orchestrator.queue.heartbeat(orchestrator.queueName, request.job).then(alive => {
      if (!alive) controller.abort();
    }).catch(error => {
      // A touch the database did not answer says nothing about the claim: only the queue's own `alive === false`
      // or the fence inside `complete` says the claim lapsed. The failure is written down and the stage keeps its
      // result, so one transient error does not abort a healthy attempt or discard what it finished (madarch-7okm).
      heartbeatFailure ??= { error };
      orchestrator.log(`fill-orchestrator: the touch of the claim of job ${request.job.id} failed during ${unit.unitId}; the attempt keeps its result and the completion fence decides whether the claim lapsed: ${errorText(error)}`);
    }).finally(() => { touching = undefined; });
  }, orchestrator.limits.heartbeatSeconds * 1000 / 3);
  touch.unref?.();
  try {
    for (const event of startEvents) await orchestrator.sink?.(event);

    let producerOutcome: ProducerOutcomeDraft | undefined;
    const notes: { note: string; fraction: number | null; at: number }[] = [];
    const reader = await orchestrator.graph(unitRef(unit, plan));
    // The graph this attempt's stage reads through: every read is recorded as the generation's dependency, and the
    // same reader serves the stage's own reads and its `validate`, so nothing reads the graph unrecorded.
    type PendingRead = {
      read: Parameters<typeof recordUnitReads>[1][number];
      event: Parameters<typeof appendProgresses>[1][number];
      resolve: () => void;
      reject: (error: unknown) => void;
    };
    let pendingReads: PendingRead[] = [];
    let recordedReadsInAttempt = 0;
    let flushingReads = false;
    let scheduledReads = false;
    let activeFlush: Promise<void> | undefined;
    const flushReads = (): Promise<void> => {
      if (activeFlush !== undefined) return activeFlush;
      activeFlush = flushReadBatch().finally(() => { activeFlush = undefined; });
      return activeFlush;
    };
    const flushReadBatch = async (): Promise<void> => {
      scheduledReads = false;
      flushingReads = true;
      try {
        while (pendingReads.length > 0) {
          const batch = pendingReads;
          pendingReads = [];
          let stored: Awaited<ReturnType<typeof appendProgresses>>;
          try {
            stored = await writeOrchestration(database, async tx => {
              await lockFillScope(tx, unit.runId);
              const current = await readUnitIn(tx, unit.unitId);
              if (current?.generation !== unit.generation || current.context.fence !== fence || current.state !== 'running') throw new AttemptStaleError('tracked read belongs to an obsolete attempt');
              await recordUnitReadBatchIn(tx, batch.map(entry => entry.read));
              recordedReadsInAttempt += batch.length;
              return await appendProgressBatchIn(tx, batch.map(entry => entry.event));
            });
          } catch (error) {
            for (const entry of batch) entry.reject(error);
            continue;
          }
          for (const [index, entry] of batch.entries()) {
            try {
              if (orchestrator.sink !== undefined) await orchestrator.sink(stored[index]!);
              entry.resolve();
            } catch (error) {
              entry.reject(error);
            }
          }
        }
      } finally {
        flushingReads = false;
      }
    };
    const trackedReader = (): { graph: StageGraphReader; close: () => Promise<void> } => {
      let closed = false;
      const active = new Set<Promise<readonly unknown[]>>();
      const query = async (text: string): Promise<readonly unknown[]> => {
        if (closed) throw new Error('the attempt graph reader is closed');
        const rows = await withSpan('graph.orchestrator.trackedReader', {}, async () => await reader.query(text));
        if (closed) throw new Error('the attempt graph reader is closed');
        const read = { unitId: unit.unitId, generation: unit.generation, query: recordedReadText(text), rows, membership: answerMembership(text, rows), at: orchestrator.clock() };
        const event = { runId: unit.runId, at: orchestrator.clock(), stage: unit.stageId, unitId: unit.unitId, generation: unit.generation, kind: 'unit-read' as const, summary: `${unit.unitId} read "${text}" and answered ${rows.length} ${rows.length === 1 ? 'row' : 'rows'}` };
        await new Promise<void>((resolve, reject) => {
          pendingReads.push({ read, event, resolve, reject });
          if (!flushingReads && !scheduledReads) {
            scheduledReads = true;
            setImmediate(() => { void flushReads(); });
          }
        });
        return rows;
      };
      return {
        graph: { query: (text: string) => {
          const pending = withSpan('graph.orchestrator.trackedReader', {}, async () => await query(text));
          active.add(pending);
          void pending.then(() => active.delete(pending), () => active.delete(pending));
          return pending;
        } },
        close: async () => {
          closed = true;
          await flushReads();
          await Promise.allSettled([...active]);
        },
      };
    };
    const executionReader = trackedReader();
    const attemptReader = executionReader.graph;
    // Everything the attempt opens — its authority and progress notes — is opened inside one try:
    // resolving the stage's configuration can refuse (a configuration that moved mid-run, a stage the graph does not
    // hold), and a refusal there must release its authority.
    let context: StageContext | undefined;
    let attemptOperations: Awaited<ReturnType<UnitOperations['open']>> | undefined;
    let result: StageExecutionResult | undefined;
    let failure: StageThrow | undefined;
    try {
      const config = stageConfiguration(await currentGraph(orchestrator, unit.runId), unit.stageId);
      orchestrator.authority.set(authorityKey(unit.unitId, unit.generation), controller);
      // The sealed set this generation holds, when it holds one: a unit that split and
      // was joined finds its sealed children here (decision 0027), which is how the
      // attempt that follows its join knows to build on them rather than seal them
      // again — the store's own answer, read once per attempt, and no graph read that
      // a child's publication could move.
      const sealedChildren = await readSealedChildren(database, unit.unitId, unit.generation, true);
      const immediate = attemptOperations = await orchestrator.operations.open({unit,plan,job:request.job,queue:orchestrator.queue});
      // Whether this run's plan holds the stage's finalizing barrier: the plan rows say it, never the stage's own
      // wishes, so a final batch is admitted exactly where something will finish what it defers (ALX-2107).
      const finalizerPlanned = stage.finalizesDeferred === undefined ? undefined
        : (await readUnit(database, unitIdFor(unit.stageId, stage.finalizesDeferred)))?.runId === unit.runId;
      context = {
        ...(plan.addressedCheck === undefined ? {} : { addressedCheck: { scope: plan.scope, reason: plan.addressedCheck.reason } }),
        ...(finalizerPlanned === undefined ? {} : { finalizerPlanned }),
        ...(inapplicableParentKinds === undefined ? {} : { inapplicableParentKinds }),
        ...{operationSourceUid:immediate.sourceUid,operationUnitUid:immediate.unitUid,executeOperation:<Result>(key:string,request:unknown,apply:(tx:import('../history-types.js').OuterTransaction,context:import('../graph/operation-host.js').OperationWriteContext)=>Promise<Result>,preconditions?:readonly import('../graph/operation-host.js').OperationPrecondition[],agentSubmission?:true)=>immediate.host.execute({key,request,...(preconditions===undefined?{}:{preconditions}),...(agentSubmission===undefined?{}:{agentSubmission})},apply)},
        // The barrier's own attempt replays what earlier units deferred: it hands over the reference alone, and the
        // host reads the group's body and the producer's capability from the receipt under its lock.
        ...(orchestrator.operations.replayDeferredOperation === undefined ? {} : {replayDeferredOperation:(ref:DeferredOperationRef)=>orchestrator.operations.replayDeferredOperation!({unit,plan,job:request.job,queue:orchestrator.queue},ref)}),
        ...(orchestrator.operations.openDeferred === undefined ? {} : {openDeferred:async()=>await orchestrator.operations.openDeferred!({unit,plan,job:request.job,queue:orchestrator.queue})}),
        operationAttempt: { generation: unit.generation, attempt: started.record.context.attempt },
        openTextQuestion: (...args) => immediate.host.openTextQuestion(...args),
        writeAgentUsage: records => immediate.host.writeAgentUsage(records),
        writeAgentJournal: journal => immediate.host.writeAgentJournal(journal),
        completeOutcome:outcome=>{producerOutcome=outcome;},
        runId: unit.runId,
        unit: { id: plan.stageUnitId, scope: plan.scope },
        // The split bounds this run holds: a stage that splits its own work asks for the children this run accepts,
        // not the ones its own defaults would name (ALX-2118).
        split: { fanout: orchestrator.limits.maxSplitChildren, depth: orchestrator.limits.maxSplitDepth },
        config,
        graph: attemptReader,
        ...(sealedChildren.length === 0 ? {} : { sealedChildren }),
        // A stage reports its progress synchronously; the notes are kept in order and written as the run's
        // own durable events the moment the attempt ends, so a lost write is an error rather than a silence.
        progress: (note: string, fraction?: number) => {
          notes.push({ note, fraction: fraction ?? null, at: orchestrator.clock() });
        },
        signal: controller.signal,
      };
      result = await withSpan('attempt.execute', { 'madarch.unit': unit.unitId, 'madarch.stage': unit.stageId }, async (executeSpan) => {
        const answered = await stage.execute({ id: plan.stageUnitId, scope: plan.scope }, context as StageContext);
        executeSpan.setAttribute('madarch.outcome', answered.outcome);
        return answered;
      });
    } catch (error) {
      failure = classifyStageThrow(error);
      if (failure.kind === 'blocked') result = { outcome: 'blocked', reason: failure.reason };
    } finally {
      await executionReader.close();
      orchestrator.authority.delete(authorityKey(unit.unitId, unit.generation));
      // What the stage reported is the run's own durable progress, written whether the unit finished or
      // raised: a lost write is an error here, never a silence.
      for (const note of notes) {
        await emit(orchestrator, { runId: unit.runId, at: note.at, stage: unit.stageId, unitId: unit.unitId, generation: unit.generation, kind: 'unit-progress', summary: note.fraction === null ? note.note : `${note.note} (${Math.round(note.fraction * 100)}%)` });
      }
    }
    // Stop already settled the generation. The stage has now drained its agent
    // accounting under the still-active lease, so release the job it held.
    if (controller.signal.aborted) {
      const current = await readUnit(database, unit.unitId);
      if (current?.generation === unit.generation && current.state === 'cancelled') {
        const completed = await orchestrator.queue.complete(orchestrator.queueName, request.job, { cancelled: true });
        return { claimed: true, unitId: unit.unitId, generation: unit.generation, result: 'cancelled', job: completed ? 'completed' : 'none' };
      }
    }
    // A unit a bound of its own run stopped fails here, with that reason: another attempt meets the same bound, and a retry
    // loop that only waits out the wall is no work at all (owner's decision, 2026-11-15).
    if (failure?.kind === 'bound' && failure.bound === 'pause') {
      // The run's soft budget reached the bound and cut this turn (owner's decision, 2026-11-30): the generation is
      // released as cancelled by the pause, its claim settles rather than failing, and nothing is retried — the run is
      // paused, and the attempt that carries it on plans what this generation did not publish.
      const bound = failure;
      const at = orchestrator.clock();
      let cancelledEvent: FillProgressEvent | undefined;
      let cancelled: boolean;
      try {
        cancelled = await writeOrchestration(orchestrator.database, async tx => {
          await lockFillScope(tx, unit.runId);
          // The claim is the run's own lock: an attempt whose job the queue handed on writes nothing of this generation.
          if (!await orchestrator.queue.fence(request.job, tx)) return false;
          const current = await readUnitIn(tx, unit.unitId);
          if (current === null || current.generation !== unit.generation || isFinalUnitState(current.state)) return false;
          const step = await advanceUnitIn(tx, { unitId: unit.unitId, event: { type: 'cancel', at, cause: bound.message } });
          if (!step.ok) return false;
          if (!await orchestrator.queue.complete(orchestrator.queueName, request.job, { reason: bound.message }, tx)) {
            throw new AttemptStaleError('the paused unit no longer holds its queue claim');
          }
          cancelledEvent = await appendProgressIn(tx, { runId: unit.runId, at, stage: unit.stageId, unitId: unit.unitId, generation: unit.generation, kind: 'unit-cancelled', summary: `${unit.unitId} is cancelled by the run's spend bound and is not retried: ${bound.message}` });
          return true;
        });
      } catch (error) {
        if (error instanceof AttemptStaleError) return await claimLapsed(orchestrator, unit, request.job, bound.message);
        throw error;
      }
      if (!cancelled) return await claimLapsed(orchestrator, unit, request.job, bound.message);
      if (cancelledEvent !== undefined) await orchestrator.sink?.(cancelledEvent);
      return { claimed: true, unitId: unit.unitId, generation: unit.generation, result: 'cancelled', summary: bound.message, job: 'completed' };
    }
    if (failure?.kind === 'bound' || failure?.kind === 'contract' || failure?.kind === 'closure') {
      // A bound its run declares, a declaration that refuses the answer, and a closure that cannot run under this
      // interpreter or with these files, are the same wall on every attempt: the generation fails at once, and no
      // retry is spent on it (owner's decision, 2026-11-15; ALX-3123; ALX-4384).
      const stopped = failure;
      const cause = stopped.kind === 'bound' ? 'bound-exhausted' : 'contract-refused';
      const summary = stopped.kind === 'bound'
        ? `${unit.unitId} was stopped by its ${stopped.bound} bound and is not retried: ${stopped.message}`
        : stopped.kind === 'closure'
          ? `${unit.unitId} is not retried: its plugin closure is refused (${stopped.code}): ${stopped.message}`
          : `${unit.unitId} is not retried: its declaration refuses the answer (${stopped.code}): ${stopped.message}`;
      const at=orchestrator.clock();
      const operation=await orchestrator.operations.open({unit,plan,job:request.job,queue:orchestrator.queue});
      let failedEvent: FillProgressEvent | undefined;
      let failed: boolean;
      try {
        failed=await operation.host.fail(summary,async(tx,writeContext)=>{
          const step=await advanceUnitIn(tx,{unitId:unit.unitId,event:{type:'fail',at,generation:unit.generation,fence,cause}},writeContext);
          if(!step.ok)throw new Error(`${new URL(import.meta.url).pathname}:1660: FAILURE_CONFLICT ${step.refusal.reason}`);
          failedEvent=await appendProgressIn(tx,{runId:unit.runId,at,stage:unit.stageId,unitId:unit.unitId,generation:unit.generation,kind:'unit-failed',summary});
        });
      } catch (error) {
        if (error instanceof AttemptStaleError) return await claimLapsed(orchestrator, unit, request.job, stopped.message);
        const cancelled = await cancelSettledAttempt(orchestrator, unit, request.job, errorText(error));
        if (cancelled !== undefined) return cancelled;
        throw error;
      }
      if (!failed) return await claimLapsed(orchestrator, unit, request.job, stopped.message);
      if(failedEvent!==undefined)await orchestrator.sink?.(failedEvent);
      return {claimed:true,unitId:unit.unitId,generation:unit.generation,result:'failed',summary,job:'failed'};
    }
    if (failure?.kind === 'stale') return await claimLapsed(orchestrator, unit, request.job, failure.message);
    if (failure?.kind === 'raised' || result === undefined) {
      const text = failure?.kind === 'raised' ? failure.text : 'it answered nothing';
      const cancelled = await cancelSettledAttempt(orchestrator, started.record, request.job, text);
      if (cancelled !== undefined) return cancelled;
      return await retryAttempt(orchestrator, { unit: started.record, fence, job: request.job, cause: 'transient-failure', reason: `the stage raised: ${text}`, summary: `${unit.unitId} raised: ${text}` });
    }

    if (result.outcome === 'blocked') {
      const blocked = await takeAttemptStep(orchestrator, { unit, step: 'block', job: request.job, event: { type: 'block', at: orchestrator.clock(), generation: unit.generation, fence, reason: result.reason }, progress: { runId: unit.runId, at: orchestrator.clock(), stage: unit.stageId, unitId: unit.unitId, generation: unit.generation, kind: 'unit-blocked', summary: `${unit.unitId} is blocked: ${result.reason}` } });
      if (!blocked.ok) return (await cancelSettledAttempt(orchestrator, started.record, request.job, blocked.outcome.summary ?? 'run cancelled')) ?? blocked.outcome;

      return { claimed: true, unitId: unit.unitId, generation: unit.generation, result: 'blocked', summary: result.reason, job: 'completed' };
    }
    if (result.outcome === 'split') {
      return await splitAttempt(orchestrator, { unit: started.record, plan, fence, job: request.job, children: result.children, ...(result.plan === undefined ? {} : { splitPlan: result.plan }) });
    }

    let stopCheck: string | undefined;
    if (plan.addressedCheck !== undefined && producerOutcome !== undefined && !producerClean(producerOutcome)) {
      const found = await snapshotTransaction(database, tx =>
        stage.requiredParentAvailable?.(tx, [plan.scope]) ?? activeParentExistsIn(tx, [plan.scope]));
      if (!found) {
        const evidence = addressedEvidence(started.record.inputsDigest, producerOutcome);
        if (evidence === plan.addressedCheck.evidence) {
          stopCheck = `The same inputs and outcome provided no new evidence for the required ${plan.scope} input.`;
        } else if (started.record.context.retriesLeft === 0) {
          stopCheck = `The check reached its attempt limit without supplying the required ${plan.scope} input.`;
        } else {
          const reason = `The check found different evidence, but the required ${plan.scope} input is still missing.`;
          return await retryAttempt(orchestrator, {
            unit: started.record, fence, job: request.job, cause: 'check-evidence-changed',
            reason, summary: reason, addressedEvidence: evidence,
          });
        }
      }
    }

    {
      const immediate=attemptOperations ?? await orchestrator.operations.open({unit,plan,job:request.job,queue:orchestrator.queue});
      const terminal={unitId:unit.unitId,generation:unit.generation};
      let published: FillProgressEvent | undefined;
      try {
        await immediate.host.execute({key:'complete',request:terminal,completion:{output:terminal,enqueue:[],...(producerOutcome===undefined?{}:{outcome:producerOutcome})}},async (tx,writeContext)=>{
          const step=await advanceUnitIn(tx,{unitId:unit.unitId,event:{type:'complete',at:orchestrator.clock(),generation:unit.generation,fence},hasTrackedReads:recordedReadsInAttempt>0},writeContext);
          if(!step.ok)throw new Error(`${new URL(import.meta.url).pathname}:1850: TERMINAL_CONFLICT ${step.refusal.reason}`);
          if (stopCheck !== undefined) await updateAddressedCheckIn(tx, plan, { stopReason: stopCheck });
          published=await appendProgressIn(tx,{runId:unit.runId,at:orchestrator.clock(),stage:unit.stageId,unitId:unit.unitId,generation:unit.generation,kind:'unit-published',summary:`${unit.unitId} completed; accepted operations remain visible`});
          return {completed:true};
        });
      } catch (error) {
        if (error instanceof AttemptStaleError) return await claimLapsed(orchestrator, unit, request.job, error.message);
        const cancelled = await cancelSettledAttempt(orchestrator, unit, request.job, errorText(error));
        if (cancelled !== undefined) return cancelled;
        throw error;
      }
      if(published!==undefined)await orchestrator.sink?.(published);
      return {claimed:true,unitId:unit.unitId,generation:unit.generation,result:'published',job:'completed'};
    }
  } finally {
    // The touch in flight when the attempt ended is awaited here, so a rejection it carries is settled by the
    // catch above before the attempt returns and never reaches an unhandled-rejection handler.
    clearInterval(touch);
    await touching;
    if (heartbeatFailure !== undefined) annotateSpan({ 'madarch.heartbeatFailure': String(heartbeatFailure.error) });
  }
}

/** A wall-clock moment as ISO text: a retry summary names a readable time, never raw epoch milliseconds. */
function readableTime(at: number): string {
  return new Date(at).toISOString();
}

/** What ending an attempt nothing will finish did. */
interface EndedAttempt {
  /** The step the sweep took, or null when the unit moved, or the queue still owns an attempt for it. */
  readonly swept: SweptUnit | null;
  /** True when the queue job the caller held was settled with the step. */
  readonly settledJob: boolean;
}

/**
 * Ends an attempt nothing will finish: a unit stands `running` while the claim of its attempt is gone.
 * The worker that started it died, its lease lapsed by time, or the queue's own maintenance settled the
 * claim, and the generation is left in a state no step of the machine can leave — so the run that planned
 * it can never settle (`madarch-vmx9`). The machine's own `lease-expired` retry is the step that ends such
 * an attempt: the retry is scheduled, and the wake its moment brings enqueues it, or the generation fails
 * when it has no retry left. Both are one transaction, and a claim the caller holds is settled in that
 * same transaction.
 *
 * A caller holding no claim asks the queue instead, and a key the queue still holds is an attempt this
 * pass must not end.
 */
async function endEndedAttempt(
  orchestrator: FillOrchestrator,
  request: {
    readonly unit: UnitRecord;
    readonly at: number;
    readonly reason: string;
    readonly job?: ClaimedJob<{ readonly unitId: string; readonly generation: number }>;
  },
): Promise<EndedAttempt> {
  const database = orchestrator.database;
  const unit = request.unit;
  let stored: FillProgressEvent | undefined;
  const answered = await writeOrchestration(database, async tx => {
    await lockFillScope(tx, unit.runId);
    const current = await readUnitIn(tx, unit.unitId);
    if (current === null || current.state !== 'running' || current.generation !== unit.generation) return { swept: null, settledJob: false } as const;
    // The claim in hand is the attempt's own job, and the queue judges a settle by the job's state and its
    // retry count, never by its lease: an attempt whose lease lapsed by time therefore settles the job it
    // still holds, here, in the transaction that takes the step, and its key is free for the retry the step
    // schedules. A job the queue handed to a later attempt, or settled on its own, refuses that settle — and
    // the key the queue still holds then answers that an attempt for the unit is in force, which this pass
    // must not end under.
    const settledJob = request.job === undefined ? false : await orchestrator.queue.complete(orchestrator.queueName, request.job, { reason: request.reason }, tx);
    if (await orchestrator.queue.holdsUnfinished(orchestrator.queueName, unit.unitId, tx)) return { swept: null, settledJob: false } as const;
    const retryAt = request.at + orchestrator.limits.retryDelayMs;
    let swept: SweptUnit;
    if (current.context.retriesLeft > 0) {
      const step = await advanceUnitIn(tx, { unitId: unit.unitId, event: { type: 'retry', at: request.at, generation: current.generation, cause: 'lease-expired', retryAt, fence: null } });
      if (!step.ok) throw new Error(`${new URL(import.meta.url).pathname}:1991: LAPSE_CONFLICT ${step.refusal.reason}`);
      stored = await appendProgressIn(tx, { runId: unit.runId, at: request.at, stage: unit.stageId, unitId: unit.unitId, generation: unit.generation, kind: 'unit-retried', summary: `${unit.unitId} stood running with no attempt in flight; its lease is ended and its retry is due at ${readableTime(retryAt)}: ${request.reason}` });
      swept = { unitId: unit.unitId, outcome: 'retried', reason: request.reason };
    } else {
      const step = await advanceUnitIn(tx, { unitId: unit.unitId, event: { type: 'fail', at: request.at, generation: current.generation, fence: current.context.fence, cause: 'retries-exhausted' } });
      if (!step.ok) throw new Error(`${new URL(import.meta.url).pathname}:1996: FAILURE_CONFLICT ${step.refusal.reason}`);
      stored = await appendProgressIn(tx, { runId: unit.runId, at: request.at, stage: unit.stageId, unitId: unit.unitId, generation: unit.generation, kind: 'unit-failed', summary: `${unit.unitId} stood running with no attempt in flight and no retry left: ${request.reason}` });
      swept = { unitId: unit.unitId, outcome: 'failed', reason: request.reason };
    }
    return { swept, settledJob } as const;
  });
  if (stored !== undefined) await orchestrator.sink?.(stored);
  return answered;
}

/**
 * Settles an active unit attempt cleanly when the parent run entered `cancelling` or `cancelled`
 * concurrently (for instance `RUN_NOT_WRITABLE run cancelling` during complete/retry/fail).
 */
async function cancelSettledAttempt(
  orchestrator: FillOrchestrator,
  unit: UnitRecord,
  job: ClaimedJob<{ readonly unitId: string; readonly generation: number }>,
  reason: string,
): Promise<WorkOutcome | undefined> {
  const run = await readRun(orchestrator.database, unit.runId);
  if (run === null || (run.state !== "cancelling" && run.state !== "cancelled")) return undefined;
  const at = orchestrator.clock();
  let cancelledEvent: FillProgressEvent | undefined;
  await writeOrchestration(orchestrator.database, async tx => {
    await lockFillScope(tx, unit.runId);
    const current = await readUnitIn(tx, unit.unitId);
    if (current !== null && current.generation === unit.generation && !isFinalUnitState(current.state)) {
      const step = await advanceUnitIn(tx, { unitId: unit.unitId, event: { type: "cancel", at, cause: reason } });
      if (step.ok) {
        cancelledEvent = await appendProgressIn(tx, {
          runId: unit.runId, at, stage: unit.stageId, unitId: unit.unitId, generation: unit.generation,
          kind: "unit-cancelled", summary: `${unit.unitId} is cancelled: ${reason}`,
        });
      }
    }
    await orchestrator.queue.complete(orchestrator.queueName, job, { reason }, tx);
  });
  if (cancelledEvent !== undefined) await orchestrator.sink?.(cancelledEvent);
  return { claimed: true, unitId: unit.unitId, generation: unit.generation, result: "cancelled", summary: reason, job: "completed" };
}

async function claimLapsed(orchestrator: FillOrchestrator, unit: UnitRecord, job: ClaimedJob<{ readonly unitId: string; readonly generation: number }>, stageReason?: string): Promise<WorkOutcome> {
  const refusal = { code: 'fill-orchestrator/claim-lapsed', reason: `fill-orchestrator: the claim of job ${job.id} lapsed during ${unit.unitId}${stageReason === undefined ? '' : `: ${stageReason}`}` };
  await emit(orchestrator, { runId: unit.runId, at: orchestrator.clock(), stage: unit.stageId, unitId: unit.unitId, generation: unit.generation, kind: 'unit-refused', summary: `${refusal.code}: ${refusal.reason}. The queue no longer held its claim, so the queue's own maintenance owns it` });
  // The refused attempt wrote nothing at all, and the claim it holds is the attempt's own job: a lease that
  // lapsed by time still leaves that job the worker's to settle, so the generation is ended here — its retry,
  // or its failure when no retry is left — and the job is settled in the same transaction, freeing the unit's
  // key for the retry. A claim the queue already handed on or settled refuses the settle, and then only a key
  // no job of the queue holds ends the attempt; otherwise the queue's own maintenance owns it (madarch-vmx9).
  const ended = await endEndedAttempt(orchestrator, { unit, at: orchestrator.clock(), reason: refusal.reason, job });
  if (ended.swept !== null) annotateSpan({ 'madarch.endedAttempt': ended.swept.outcome });
  return { claimed: true, unitId: unit.unitId, generation: unit.generation, result: 'refused', refusal, job: ended.settledJob ? 'completed' : 'none' };
}

async function updateAddressedCheckIn(tx: SqlExecutor, plan: UnitPlanRecord, update: { evidence?: string; stopReason?: string }): Promise<void> {
  // Admission may have attached more consumers while this attempt was running.
  const latest = await unitPlanIn(tx, plan.unitId, plan.generation);
  if (latest?.addressedCheck === undefined) raise(`no addressed check recorded for ${plan.unitId}/${plan.generation}`);
  await recordAddressedCheckIn(tx, plan.unitId, plan.generation, { ...latest.addressedCheck, ...update });
}

/** Sends one attempt into a retry wait, or fails the generation when no retry is left. */
async function retryAttempt(
  orchestrator: FillOrchestrator,
  request: { readonly unit: UnitRecord; readonly fence: number; readonly job: ClaimedJob<{ unitId: string; generation: number }>; readonly cause: UnitRetryCause; readonly reason: string; readonly summary: string; readonly addressedEvidence?: string },
): Promise<WorkOutcome> {
  const unit = request.unit;
  const at = orchestrator.clock();
  const retryAt = at + orchestrator.limits.retryDelayMs;
  const plan=await planOf(orchestrator,unit);
  const operation=await orchestrator.operations.open({unit,plan,job:request.job,queue:orchestrator.queue});
  let stored: FillProgressEvent | undefined;
  if(unit.context.retriesLeft===0){
    let failed: boolean;
    try {
      failed=await operation.host.fail(request.reason,async (tx,writeContext)=>{
        const step=await advanceUnitIn(tx,{unitId:unit.unitId,event:{type:'fail',at,generation:unit.generation,fence:request.fence,cause:'retries-exhausted'}},writeContext);
        if(!step.ok)throw new Error(`${new URL(import.meta.url).pathname}:1800: FAILURE_CONFLICT ${step.refusal.reason}`);
        stored=await appendProgressIn(tx,{runId:unit.runId,at,stage:unit.stageId,unitId:unit.unitId,generation:unit.generation,kind:'unit-failed',summary:request.reason});
      });
    } catch (error) {
      if (error instanceof AttemptStaleError) return await claimLapsed(orchestrator, unit, request.job, request.reason);
      const cancelled = await cancelSettledAttempt(orchestrator, unit, request.job, errorText(error));
      if (cancelled !== undefined) return cancelled;
      throw error;
    }
    if (!failed) return await claimLapsed(orchestrator, unit, request.job, request.reason);
    if(stored!==undefined)await orchestrator.sink?.(stored);
    return {claimed:true,unitId:unit.unitId,generation:unit.generation,result:failed?'failed':'refused',summary:request.reason,job:failed?'failed':'none'};
  }

  try {
    await operation.host.execute({key:`retry:${unit.context.attempt}`,request:{cause:request.cause,reason:request.reason},completion:{unitState:'retry_wait',output:{reason:request.reason},enqueue:[{queue:orchestrator.queueName,data:{unitId:unit.unitId,generation:unit.generation},singletonKey:unit.unitId,startAfter:new Date(retryAt)}]}},async(tx,writeContext)=>{
      const step=await advanceUnitIn(tx,{unitId:unit.unitId,event:{type:'retry',at,generation:unit.generation,cause:request.cause,retryAt,fence:request.fence}},writeContext);
      if(!step.ok)throw new Error(`${new URL(import.meta.url).pathname}:1750: RETRY_CONFLICT ${step.refusal.reason}`);
      if (request.addressedEvidence !== undefined) await updateAddressedCheckIn(tx, plan, { evidence: request.addressedEvidence });
      stored=await appendProgressIn(tx,{ runId: unit.runId, at, stage: unit.stageId, unitId: unit.unitId, generation: unit.generation, kind: 'unit-retried', summary: `${request.summary}; the attempt is retried at ${readableTime(retryAt)}` });
      return true;
    });
  } catch (error) {
    if (error instanceof AttemptStaleError) return await claimLapsed(orchestrator, unit, request.job, request.reason);
    const cancelled = await cancelSettledAttempt(orchestrator, unit, request.job, errorText(error));
    if (cancelled !== undefined) return cancelled;
    throw error;
  }
  if(stored!==undefined)await orchestrator.sink?.(stored);
  return { claimed: true, unitId: unit.unitId, generation: unit.generation, result: 'retried', summary: request.summary, job: 'completed' };
}

/**
 * The child generation one split seals, decided under the seal's own scope
 * lock (ALX-2023, madarch-47vw.8): the generation this run already stands on
 * when the child is its own, and otherwise this run's generation opened over
 * what an ended run left. A generation an ended run left live without
 * publishing is released first, the cancel such a run's generations still
 * take, and a generation that ended without publishing is retried; both steps
 * open this run's generation over it, so the seal names the generation this
 * run will actually join. A generation of a run that has not ended, and one
 * that already published, is refused: a child of a split is this run's to
 * seal, and a published generation is work this split inherits rather than
 * reopens.
 */
async function sealedChildGenerationIn(
  tx: OwnerTransaction,
  options: { readonly unitId: string; readonly product: string; readonly runId: string; readonly stageId: string; readonly scopeKey: string; readonly inputsDigest: string; readonly retries: number; readonly at: number },
): Promise<{ readonly ok: true; readonly record: UnitRecord } | { readonly ok: false; readonly reason: string }> {
  const current = await readUnitIn(tx, options.unitId);
  const create = async (): Promise<UnitRecord> => await createUnitIn(tx, {
    unitId: options.unitId, product: options.product, runId: options.runId, stageId: options.stageId,
    scopeKey: options.scopeKey, inputsDigest: options.inputsDigest, retries: options.retries, at: options.at,
  });
  if (current === null) return { ok: true, record: await create() };
  if (current.runId === options.runId) {
    // The same run's own child: a repeat split converges on the generation it already opened.
    if (current.inputsDigest !== options.inputsDigest) return { ok: false, reason: `its generation ${String(current.generation)} stands on inputs ${current.inputsDigest}, which are not this split's ${options.inputsDigest}` };
    return { ok: true, record: current };
  }
  const owner = await readRunIn(tx, current.runId);
  const stands = owner === null ? '' : `, which stands ${owner.state}`;
  if (owner !== null && !ENDED_RUN_STATES.includes(owner.state)) {
    return { ok: false, reason: `it stands in run "${current.runId}"${stands}: a child of this split is this run's to seal` };
  }
  if (!RETRYABLE_UNIT_STATES.includes(current.state)) {
    if (!LIVE_UNPUBLISHED_UNIT_STATES.includes(current.state)) {
      return { ok: false, reason: `it stands in run "${current.runId}"${stands}, and its generation ${String(current.generation)} is ${current.state}: a child of this split is this run's to seal` };
    }
    const released = await advanceUnitIn(tx, { unitId: options.unitId, event: { type: 'cancel', at: options.at, cause: `run "${current.runId}" ended without publishing generation ${String(current.generation)}` } });
    if (!released.ok) return { ok: false, reason: released.refusal.reason };
  }
  const retried = await retryGenerationIn(tx, { unitId: options.unitId, runId: options.runId, inputsDigest: options.inputsDigest, retries: options.retries, at: options.at });
  return retried.ok ? { ok: true, record: retried.record } : { ok: false, reason: retried.refusal.reason };
}

/**
 * Seals the child set of a split: the children are created, each with its own
 * place in the plan and its own inputs digest, and the parent's checkpoint lands
 * in the same transaction, so a parent is waiting for exactly the children that
 * were sealed with it or for none of them. A split the limits refuse blocks the
 * parent with the reason instead, rather than decomposing without a bound.
 */
async function splitAttempt(
  orchestrator: FillOrchestrator,
  request: {
    readonly unit: UnitRecord;
    readonly plan: UnitPlanRecord;
    readonly fence: number;
    readonly job: ClaimedJob<{ unitId: string; generation: number }>;
    readonly children: readonly { readonly id: string; readonly scope: string; readonly estimatedTokens?: number }[];
    /**
     * The bounds the stage's own split declares, when it declares them: a key plan is the stage's validated list of
     * partitions, split by the stage itself, and the levels it needs are what bound it. The run's own depth bound
     * governs every other split (ALX-2118).
     */
    readonly splitPlan?: import('./stage.js').StageSplitPlan;
    /**
     * The writes the stopping attempt made before it split (0026: "a unit at a limit
     * returns what it has with its coverage"): the parent's checkpoint, recorded in
     * the same transaction that seals the children, so the graph holds what the
     * parent established even though the parent publishes nothing yet.
     */
  },
): Promise<WorkOutcome> {
  const database = orchestrator.database;
  const unit = request.unit;
  const at = orchestrator.clock();
  const refuse = async (reason: string): Promise<WorkOutcome> => {
    // A split that cannot be sealed still records what the stopping attempt wrote — 0026's "a unit at a limit
    // returns what it has with its coverage" — so the graph keeps what the unit established and the block's reason
    // is the only thing left to resolve. It is a draft row of its own generation, replaced by the next attempt's.
    // A blocked step is taken through `takeAttemptStep`: a step the machine refuses settles this worker's claim
    // (madarch's 19.7), so a parent the sweep moved under this attempt leaves no unsettled job behind it.
    const blocked = await takeAttemptStep(orchestrator, { unit, step: 'block', job: request.job, event: { type: 'block', at, generation: unit.generation, fence: request.fence, reason }, progress: { runId: unit.runId, at, stage: unit.stageId, unitId: unit.unitId, generation: unit.generation, kind: 'unit-blocked', summary: `${unit.unitId} cannot split: ${reason}` } });
    if (!blocked.ok) return blocked.outcome;

    return { claimed: true, unitId: unit.unitId, generation: unit.generation, result: 'blocked', summary: reason, job: 'completed' };
  };
  if (request.children.length === 0) return await refuse('the split sealed no child: a split names the children its parent waits for');
  // A child names work that does not stand yet: a child that is the parent itself, one of its ancestors, a
  // unit another run works, or one whose generation already stands under other inputs is refused here,
  // before anything is sealed, rather than sealed into a set the parent can never join.
  const ancestors = await splitAncestors(orchestrator, unit.unitId, unit.generation);
  const candidateChildIds = request.children
    .filter((child) => child.id.trim() !== '')
    .map((child) => unitIdFor(unit.stageId, child.id));
  const existingChildren = candidateChildIds.length === 0
    ? new Map<string, UnitRecord>()
    : new Map((await snapshotTransaction(database, (tx) => readUnitsNamedIn(tx, candidateChildIds))).map((row) => [row.unitId, row] as const));
  for (const child of request.children) {
    if (child.id.trim() === '') return await refuse('the split names a child with no id: a child is named by the unit id its plan gives it');
    const childUnitId = unitIdFor(unit.stageId, child.id);
    if (ancestors.has(childUnitId)) {
      return await refuse(`the split names "${childUnitId}" as a child, and it stands on this split's own path: a unit cannot be its own descendant`);
    }
    const existing = existingChildren.get(childUnitId) ?? null;
    if (existing === null) continue;
    if (existing.runId !== unit.runId) {
      const owner = await readRun(database, existing.runId);
      const ended = owner === null || ENDED_RUN_STATES.includes(owner.state);
      // A child generation an ended run left unpublished — live, or ended retryable — is recovered under the seal's
      // own lock, in the transaction below; anything else another run stands on is refused here.
      if (!ended || !(RETRYABLE_UNIT_STATES.includes(existing.state) || LIVE_UNPUBLISHED_UNIT_STATES.includes(existing.state))) {
        return await refuse(`the split names "${childUnitId}" as a child, and it stands in run "${existing.runId}"${owner === null ? '' : `, which stands ${owner.state}`}: a child of this split is this run's to seal`);
      }
      continue;
    }
    const childRef: UnitRef = { stageId: unit.stageId, stageUnitId: child.id, unitId: childUnitId, scope: child.scope, generation: existing.generation };
    const childDigest = (await cacheKeyFor(orchestrator, childRef)).digest;
    if (existing.inputsDigest !== childDigest) {
      return await refuse(`the split names "${childUnitId}" as a child, and its generation ${existing.generation} stands on inputs ${existing.inputsDigest}, which are not this split's ${childDigest}`);
    }
  }
  if (request.children.length > orchestrator.limits.maxSplitChildren) {
    return await refuse(`the split names ${request.children.length} children, more than the ${orchestrator.limits.maxSplitChildren} one split may seal`);
  }
  // A parent that already split has settled its children — published, or failed under the run's own policy — and is
  // running again because it joined them: sealing that same set again would re-run settled work and, for a unit that
  // stops at its limit every time, never end. The comparison is against the child ids this generation sealed, never
  // their state, so the failed child of an `accept-partial` run is covered too. A genuinely different split is
  // allowed, because it names children this generation did not seal.
  const sealedBefore = await readSealedChildren(database, unit.unitId, unit.generation);
  if (sealedBefore.length > 0) {
    const sealed = new Set(sealedBefore.map((child) => child.unitId));
    const named = request.children.map((child) => unitIdFor(unit.stageId, child.id));
    if (named.length > 0 && named.every((childUnitId) => sealed.has(childUnitId))) {
      return await refuse(`the split names ${String(named.length)} ${named.length === 1 ? 'child' : 'children'} this generation already sealed (${named.sort(byCodePoint).join(', ')}): a parent whose children settled builds on them rather than sealing them again`);
    }
  }
  const depth = await splitDepth(orchestrator, unit.unitId, unit.generation);
  // A stage's own key plan is bounded by the levels its validated list needs, not by the run's generic depth: a
  // repository planned into more partitions than one level of the tree holds would otherwise ask for a split the run
  // refuses, and every unit of that level would stand blocked with its parents waiting on them (madarch-47vw.8).
  // The plan's bound is the stage's own, computed from the size of the list it holds; the run's bound still governs
  // every split that is not such a plan, and the guards above and below it — the child count, the work, the seal and
  // the ancestry — are the same for both.
  const keyPlan = request.splitPlan?.kind === 'key-plan' ? request.splitPlan : undefined;
  const bound = keyPlan === undefined ? orchestrator.limits.maxSplitDepth : Math.max(orchestrator.limits.maxSplitDepth, keyPlan.levels);
  if (depth + 1 > bound) {
    return await refuse(keyPlan === undefined
      ? `the split would nest ${depth + 1} deep, past the ${orchestrator.limits.maxSplitDepth} splits may nest`
      : `the split would nest ${depth + 1} deep, past the ${bound} levels its key plan allows`);
  }
  const work = request.children.reduce((total, child) => total + (child.estimatedTokens ?? 0), 0);
  if (work > orchestrator.limits.maxSplitWork) {
    return await refuse(`the split's children estimate ${work} tokens of work together, past the ${orchestrator.limits.maxSplitWork} one split may seal`);
  }
  const childKeys = await Promise.all(request.children.map(async child => {
    const ref: UnitRef = { stageId: unit.stageId, stageUnitId: child.id, unitId: unitIdFor(unit.stageId, child.id), scope: child.scope, generation: 1 };
    return await cacheKeyFor(orchestrator, ref);
  }));
  class SplitRefused extends Error {
    constructor(readonly refusal: { readonly code: string; readonly reason: string }) { super(refusal.reason); }
  }
  let splitEvents: readonly FillProgressEvent[] = [];
  const sealed = await ownTransaction(here(), orchestrator, `sealSplit(${unit.unitId}/${unit.generation})`, ['node','edge','assertion'], async (executor) => {
    await lockFillScope(executor, unit.runId);
    const children: { unitId: string; generation: number }[] = [];
    for (const [index, child] of request.children.entries()) {
      const childUnitId = unitIdFor(unit.stageId, child.id);
      const { digest, versions } = childKeys[index]!;
      const realized = await sealedChildGenerationIn(executor, {
        unitId: childUnitId, product: orchestrator.product, runId: unit.runId, stageId: unit.stageId,
        scopeKey: child.id, inputsDigest: digest, retries: orchestrator.limits.retries, at,
      });
      if (!realized.ok) throw new SplitRefused({ code: 'fill-orchestrator/unit-in-another-run', reason: `the split names "${childUnitId}" as a child, and ${realized.reason}` });
      const created = realized.record;
      await recordUnitPlanIn(executor, {
        unitId: childUnitId, generation: created.generation, runId: unit.runId, stageId: unit.stageId,
        stageUnitId: child.id, scope: child.scope, stagePosition: request.plan.stagePosition,
        planPosition: request.plan.planPosition + index, at,
        cacheVersions: versions,
      });
      children.push({ unitId: childUnitId, generation: created.generation });
    }
    // 0027's split "atomically persist[s] the parent's checkpoint and a sealed child set": the checkpoint is the
    // parent's own step to `waiting_children` and the draft set its attempt wrote before it split. The set is
    // recorded here rather than at a draft step the parent never takes, so a unit that stopped at a limit keeps
    // what it has in the graph — visible as its draft — instead of handing over an empty set.
    await sealSplitIn(executor, { parentUnitId: unit.unitId, parentGeneration: unit.generation, children, at });
    const outcomes: UnitChildOutcome[] = children.map((child) => ({ unitId: child.unitId, generation: child.generation, published: false, fresh: false, failed: false }));
    const step = await advanceUnitIn(executor, {
      unitId: unit.unitId,
      event: { type: 'wait-for-children', at, generation: unit.generation, fence: request.fence, children: outcomes },
    });
    if (!step.ok) throw new SplitRefused(step.refusal);
    if (step.ok) {
      await orchestrator.queue.complete(orchestrator.queueName, request.job, { reason: `suspended for ${children.length} children` }, executor);
      splitEvents = await appendProgressBatchIn(executor, [
        ...children.map(child => ({ runId: unit.runId, at, stage: unit.stageId, unitId: child.unitId, generation: child.generation, kind: 'unit-planned' as const, summary: `sealed ${child.unitId} as a child of ${unit.unitId}` })),
        { runId: unit.runId, at, stage: unit.stageId, unitId: unit.unitId, generation: unit.generation, kind: 'unit-split', summary: `${unit.unitId} split into ${children.length} children and waits for them` },
      ]);
    }
    return { children, step };
  }).catch(error => {
    if (error instanceof SplitRefused) return error;
    throw error;
  });
  if (sealed instanceof SplitRefused) return (await cancelSettledAttempt(orchestrator, unit, request.job, sealed.refusal.reason)) ?? await refusedStep(orchestrator, { unit, step: 'wait-for-children', job: request.job, refusal: sealed.refusal });
  for (const event of splitEvents) await orchestrator.sink?.(event);
  return { claimed: true, unitId: unit.unitId, generation: unit.generation, result: 'split', summary: `sealed ${sealed.children.length} children`, job: 'completed' };
}

/**
 * Every generation standing above one, by the splits that sealed it: the unit
 * itself, its parent, its grandparent and so on. A split's own children are
 * checked against this set, so a unit can never be sealed as its own descendant.
 */
async function splitAncestors(orchestrator: FillOrchestrator, unitId: string, generation: number): Promise<Set<string>> {
  const seen = new Set<string>([unitId]);
  let frontier: readonly { unitId: string; generation: number }[] = [{ unitId, generation }];
  while (frontier.length > 0) {
    const parents: { unitId: string; generation: number }[] = [];
    for (const child of frontier) {
      for (const parent of await readSplitParents(orchestrator.database, child.unitId, child.generation)) {
        if (seen.has(parent.unitId)) continue;
        seen.add(parent.unitId);
        parents.push({ unitId: parent.unitId, generation: parent.generation });
      }
    }
    frontier = parents;
  }
  return seen;
}

/** How many splits already stand above one generation: 0 for a unit no split produced. */
async function splitDepth(orchestrator: FillOrchestrator, unitId: string, generation: number): Promise<number> {
  const seen = new Set<string>([authorityKey(unitId, generation)]);
  let frontier: readonly { unitId: string; generation: number }[] = [{ unitId, generation }];
  let depth = 0;
  while (frontier.length > 0) {
    const parents: { unitId: string; generation: number }[] = [];
    for (const child of frontier) {
      for (const parent of await readSplitParents(orchestrator.database, child.unitId, child.generation)) {
        if (seen.has(parent.unitId)) continue;
        seen.add(parent.unitId);
        parents.push({ unitId: parent.unitId, generation: parent.generation });
      }
    }
    if (parents.length === 0) break;
    depth += 1;
    frontier = parents;
  }
  return depth;
}


// ---------------------------------------------------------------------------------------------
// The run: its evidence, its settlement, its pause, its cancellation and its staleness
// ---------------------------------------------------------------------------------------------

/** One run's own answer to finish with. */
export interface StartedRun {
  readonly ok: true;
  readonly run: RunRecord;
  readonly chain: ChainRecord;
}
export interface RefusedRunStart {
  readonly ok: false;
  readonly code: string;
  readonly reason: string;
}

/** How long a live run with no lease at all may stand unchanged before the next start treats its process as gone. */
export const RUN_ORPHAN_AFTER_MS = 5 * 60_000;

/** The pg-boss claim the caller holds while driving a pressed fill. No separate run lease is stored. */
export interface RunClaim {
  readonly queueService: QueueService;
  readonly queue: string;
  readonly job: ClaimedJob<unknown>;
}

/** Heartbeats only the queue's own claim; stopping the service leaves recovery to pg-boss. */
export function beginRunHeartbeat(orchestrator: FillOrchestrator, runId: string, claim: RunClaim | undefined): void {
  stopHeartbeat(orchestrator);
  if (claim === undefined) return;
  orchestrator.heartbeat.runId = runId;
  const timer = setInterval(() => {
    void claim.queueService.heartbeat(claim.queue, claim.job).catch(() => undefined);
  }, 5_000);
  timer.unref?.();
  orchestrator.heartbeat.timer = timer;
}

/** Stops the heartbeat when no run of this orchestrator is live. */
export function stopHeartbeat(orchestrator: { readonly heartbeat?: FillOrchestrator['heartbeat'] }): void {
  const heartbeat = orchestrator.heartbeat;
  if (heartbeat === undefined) return;
  if (heartbeat.timer !== undefined) clearInterval(heartbeat.timer);
  heartbeat.timer = undefined;
  heartbeat.runId = null;
  heartbeat.ownerToken = null;
}

/**
 * Whether the product's queue still holds a job for this run: a caller that holds no `fill-runs` claim of its own has no
 * other proof that a run whose own rows went quiet is still driven by the process that was asked for it (ALX-2024,
 * ALX-2026 finding 5). Asked with a transaction, the answer is read inside it, so the fence that serialises the run's
 * writes has the last word; `null` is an answer that proves nothing either way.
 */
export type RunHeldElsewhere = (transaction?: QueueTransaction) => Promise<boolean | null>;

/** Whether the product's queue holds the run: true for a hold, and true for a read that failed, which proves no abandonment. */
async function heldByQueueIn(transaction: QueueTransaction | undefined, held: RunHeldElsewhere | undefined): Promise<boolean> {
  if (held === undefined) return false;
  try {
    return (await held(transaction)) !== false;
  } catch {
    return true;
  }
}

/** Ends the prior attempt only on pg-boss retry proof; direct runs retain the unchanged-state recovery window. */
export async function recoverOrphanedRun(
  orchestrator: FillOrchestrator,
  options: { readonly runId: string; readonly at: number; readonly afterMs?: number; readonly heldByQueue?: RunHeldElsewhere },
): Promise<RunRecord | null> {
  // The queue's own sweep first: an attempt whose process died is handed back before the claims are read, and a live claim
  // survives it (ALX-2024). A sweep that fails proves nothing either way, so the run is left alone.
  if (!(await sweepUnitClaims(orchestrator))) return null;
  const prior = await controlWrite(orchestrator, options.runId, async tx => await readRunIn(tx, options.runId));
  if (!prior || isFinalRunState(prior.state) || !['created','planning','running','pausing','cancelling'].includes(prior.state)) return prior;
  if (!(await runIsAbandoned(orchestrator, prior, options))) return null;
  // The decision is made again inside every write-locked step below (`eligible`): a claim taken between this read and the
  // transition is a worker that holds the run, and the fence that serialises the run's writes is what the last word on
  // "nobody holds it" is taken under (ALX-2024).
  const failed = await failAndSettleRun(orchestrator, {
    runId: prior.runId, at: options.at, detail: 'the process that ran it ended',
    eligible: async (tx) => !(await unitsHoldRunIn(tx, orchestrator, prior.runId)) && !(await heldByQueueIn(tx as unknown as QueueTransaction, options.heldByQueue)),
  });
  return failed.run;
}

/**
 * Ends a run that will not finish, releasing what it holds before its end is published: every unit it did not finish is
 * skipped, the run reaches `failed` with the cause, the chain it held is settled, and — only when this call is the one
 * that moved the run — its end is written (ALX-2024). A caller that finds the run already terminal writes nothing and
 * publishes nothing: the end a run has is the answer, and a recovery racing a normal completion never replaces it.
 *
 * The whole cleanup is one write-locked transaction (ALX-2077): the unit skips, the run's `failed` step and the progress
 * it records land together or not at all. Written unit by unit, a cleanup that refused at the run's own step left the run
 * standing `running` with every unit skipped for ever (ALX-2025: 60 units skipped, the run and its chain stuck), and 60
 * sequential transactions took longer than the 30 s a `fill-runs` claim lives without a heartbeat. The caller's
 * `eligible` — the claim the attempt holds — is asked inside that same transaction, so an attempt whose claim lapsed
 * writes none of it, and the answer says so (`lapsed`).
 */
export async function failAndSettleRun(
  orchestrator: RunCleanupContext,
  options: {
    readonly runId: string;
    readonly at?: number;
    readonly cause?: 'process-ended' | 'initialization-failed';
    readonly detail: string;
    /**
     * Asked inside the write-locked transaction that holds the whole cleanup, so a reason the caller read outside the
     * lock — "nothing holds this run" — is re-proved under the fence that serialises the run's writes before anything is
     * skipped or failed. A `false` answer says the attempt that called this no longer owns the run (`lapsed`).
     */
    readonly eligible?: RunControlEligibility;
  },
): Promise<{ readonly run: RunRecord | null; readonly transitioned: boolean; readonly ended: boolean; readonly lapsed: boolean }> {
  const at = options.at ?? orchestrator.clock();
  const cause = options.cause ?? 'process-ended';
  const outcome = await controlWrite(orchestrator, options.runId, async (tx, events) => {
    const run = await readRunIn(tx, options.runId);
    if (!run || isFinalRunState(run.state) || run.state === 'paused' || run.state === 'cancelling') return { run, transitioned: false, lapsed: false };
    if (options.eligible !== undefined && !(await options.eligible(tx))) return { run, transitioned: false, lapsed: true };
    for (const unit of await readRunUnitsIn(tx, options.runId)) {
      if (isFinalUnitState(unit.state)) continue;
      const step = await advanceUnitIn(tx, { unitId: unit.unitId, event: { type: 'skip', at, cause } });
      if (step.ok) events.push(await appendProgressIn(tx, { runId: options.runId, at, stage: unit.stageId, unitId: unit.unitId, generation: unit.generation, kind: 'unit-skipped', summary: `${unit.unitId} is skipped: ${cause}` }));
    }
    const failed = await advanceRunIn(tx, { runId: run.runId, event: { type: 'fail', at, cause, detail: options.detail } });
    if (!failed.ok) return { run, transitioned: false, lapsed: false };
    events.push(await appendProgressIn(tx, { runId: run.runId, at, stage: '', unitId: '', generation: null, kind: 'run-failed', summary: `the run failed: ${options.detail}` }));
    return { run: failed.record, transitioned: true, lapsed: false };
  });
  if (!outcome.transitioned || outcome.run === null) return { run: outcome.run, transitioned: false, ended: false, lapsed: outcome.lapsed };
  await settleChain(orchestrator, outcome.run.runId, await runEvidence(orchestrator, outcome.run.runId));
  const ended = await writeFillEndIfAbsent(orchestrator.database, { runId: outcome.run.runId, state: 'failed', message: options.detail });
  return { run: outcome.run, transitioned: true, ended, lapsed: false };
}

/**
 * The moment a run last moved, as its own row and its units' rows say: a run that publishes or fails a unit moves a unit
 * row, so an actively filling run never looks like one nothing drives (ALX-2026 finding 1).
 */
export async function lastRunActivityAt(orchestrator: Pick<FillOrchestrator, 'database'>, runId: string): Promise<number | null> {
  const run = await readRun(orchestrator.database, runId);
  if (run === null) return null;
  let at = run.updatedAt;
  for (const unit of await readRunUnits(orchestrator.database, runId)) at = Math.max(at, unit.updatedAt);
  return at;
}

/**
 * Whether the queue still holds a unit of the run in flight: its own proof that a process works the run, read the way the
 * scheduler reads an unfinished unit job (ALX-2024, ALX-2026 finding 1). A unit row is written when the unit changes
 * state, so a long unit that waits on a worker, a plugin read or a retry moves no row for minutes while its job is
 * alive; the claim, not the row, says whether anyone is there. Every non-final unit is asked, because a run may hold
 * one job out of several and a caller that recovers it would race the worker still holding that one.
 */
async function unitsHoldRunIn(tx: SqlExecutor, orchestrator: { readonly queue?: FillOrchestrator['queue']; readonly queueName?: string }, runId: string): Promise<boolean> {
  if (orchestrator.queue === undefined || orchestrator.queueName === undefined) return false;
  const keys = (await readRunUnitsIn(tx, runId)).filter(unit => !isFinalUnitState(unit.state)).map(unit => unit.unitId);
  // The keys are asked as one set (ALX-2172): a run of many units costs one statement, not one per unit.
  try {
    return await orchestrator.queue.holdsAnyUnfinished(orchestrator.queueName, keys, tx as unknown as QueueTransaction);
  } catch {
    // A read that fails is not an answer that nothing holds the unit: it is no proof of abandonment, and a run recovered
    // on it would race a worker the queue still has (ALX-2024).
    return true;
  }
}

/** The queue's sweep of one product's unit claims: false when it could not be asked, which proves nothing either way. */
async function sweepUnitClaims(orchestrator: { readonly queue?: FillOrchestrator['queue']; readonly queueName?: string }): Promise<boolean> {
  if (orchestrator.queue === undefined || orchestrator.queueName === undefined) return true;
  try {
    await orchestrator.queue.recover(orchestrator.queueName);
    return true;
  } catch {
    return false;
  }
}

/** Whether a run has stood still long enough that nothing drives it any more, as a snapshot read says. */
async function runIsAbandoned(orchestrator: { readonly database: Pick<FillOrchestrator, 'database'>['database']; readonly queue?: FillOrchestrator['queue']; readonly queueName?: string }, run: RunRecord, options: { readonly at: number; readonly afterMs?: number; readonly heldByQueue?: RunHeldElsewhere }): Promise<boolean> {
  const activity = await lastRunActivityAt({ database: orchestrator.database }, run.runId);
  if (activity === null) return false;
  if (options.at - activity < (options.afterMs ?? RUN_ORPHAN_AFTER_MS)) return false;
  // The product's run as a whole, not only its units: a run that plans, or stands between two units, moves no row for
  // minutes while its `fill-runs` job is alive, and that claim — not its rows — says a process is there (ALX-2024,
  // ALX-2026 finding 5). A queue read that fails is no proof of abandonment.
  if (await heldByQueueIn(undefined, options.heldByQueue)) return false;
  // A run whose unit job the queue still holds is being worked, whatever its own rows last said: it is not recovered.
  // The units' keys are asked as one set, never one statement per unit (ALX-2172).
  const keys = (await readRunUnits(orchestrator.database, run.runId)).filter(unit => !isFinalUnitState(unit.state)).map(unit => unit.unitId);
  if (keys.length === 0 || orchestrator.queue === undefined) return true;
  try {
    return (await orchestrator.queue.holdsAnyUnfinished(orchestrator.queueName ?? '', keys)) !== true;
  } catch {
    return false;
  }
}

/**
 * Opens the product's chain of runs and creates one run in it. A chain that
 * never ran starts this run; a quiescent one wakes for it; a chain already
 * following another run is refused, because one product fills one run at a time.
 */
export async function startRun(orchestrator: FillOrchestrator, options: { readonly runId: string; readonly claim?: RunClaim; readonly heldByQueue?: RunHeldElsewhere }): Promise<StartedRun | RefusedRunStart> {
  const at = orchestrator.clock();
  // The claim this attempt holds is the run's own lock: one that lapsed is no longer this attempt's to drive, and the
  // queue has already handed the job to whoever holds it now (ALX-2024).
  if (options.claim !== undefined) {
    const held = await writeOrchestration(orchestrator.database, async tx => await options.claim!.queueService.isActive(options.claim!.job, tx));
    if (!held) return { ok: false, code: 'fill-orchestrator/claim-lapsed', reason: `fill-orchestrator: the queue's claim on run "${options.runId}" lapsed or was handed to another attempt, so this attempt does not drive it` };
  }
  // Recovery is made of short locked steps; the final start rereads the chain below.
  const known = await writeOrchestration(orchestrator.database, async tx => await openChainIn(tx, { product: orchestrator.product, at }));
  // Another run of the product that nothing has moved for the recovery window holds the chain: this run takes it only
  // after that run is ended. A run that moved inside the window is left alone, whoever waits (ALX-2026 finding 1).
  if (known.context.activeRunId !== null && known.context.activeRunId !== options.runId) {
    await recoverOrphanedRun(orchestrator, { runId: known.context.activeRunId, at, ...(options.heldByQueue === undefined ? {} : { heldByQueue: options.heldByQueue }) });
  }
  return await writeOrchestration(orchestrator.database, async tx => {
    let chain = await openChainIn(tx, { product: orchestrator.product, at });
    const run = await readRunIn(tx, options.runId) ?? await createRunIn(tx, { runId: options.runId, product: orchestrator.product, at });
    await lockFillScope(tx, run.runId);
    if (chain.state === 'active' && chain.context.activeRunId !== run.runId) {
      const held = await readRunIn(tx, chain.context.activeRunId ?? '');
      const heldState = held?.state ?? null;
      if (heldState !== null && !(TERMINAL_RUN_STATES as readonly string[]).includes(heldState)) return { ok: false, code: 'fill-orchestrator/chain-active', reason: `fill-orchestrator: the product "${orchestrator.product}" already runs ${String(chain.context.activeRunId)}, which stands ${heldState}; finish or cancel it before starting ${run.runId}` };
      const freed = await advanceChainIn(tx, { product: orchestrator.product, event: { type: 'settle', at, evidence: { runnable: 0, inFlight: 0, waiting: 0 } } });
      chain = freed.ok ? freed.record : chain;
      if (chain.state !== 'quiescent') return { ok: false, code: 'fill-orchestrator/chain-held', reason: `fill-orchestrator: the product "${orchestrator.product}" holds the chain for ${String(chain.context.activeRunId)}, which stands ${heldState ?? 'in no run this database holds'}: finish or cancel it before starting ${run.runId}` };
    }
    if (chain.state === 'idle' || chain.state === 'quiescent') {
      const step = await advanceChainIn(tx, { product: orchestrator.product, event: { type: chain.state === 'idle' ? 'start' : 'wake', at, runId: run.runId } });
      if (!step.ok) return { ok: false, code: step.refusal.code, reason: step.refusal.reason };
      chain = step.record;
    }
    return { ok: true, run, chain };
  });
}

/**
 * What one run's units say about it, as the run machine's guards read it. A unit
 * that waits for a retry whose moment has come counts as runnable: the next
 * sweep makes it so, and a run is not finished while it waits.
 */
export async function runEvidence(orchestrator: Pick<FillOrchestrator, 'database'>, runId: string, state?: () => Promise<Pick<RunStateSnapshot, 'units' | 'producerOutcomes'>>): Promise<RunEvidence> {
  const snapshot = state === undefined ? undefined : await state();
  const units = snapshot === undefined ? await readRunUnits(orchestrator.database, runId) : snapshot.units;
  // "Runnable" is everything the run still owes work for and the scheduler will put to a worker: the
  // units it may admit now (`planned`), the ones waiting for a worker (`ready`), and the ones waiting for
  // a retry whose moment the clock will bring (`retry_wait`, the moment passed or not) — a run that still
  // has a retry coming has not finished, and one whose retry is not due yet only waits.
  const runnable = units.filter((unit) => unit.state === 'ready' || unit.state === 'planned' || unit.state === 'retry_wait').length;
  const inFlight = countIn(units, ['running']);
  const waiting = countIn(units, ['waiting_children']);
  // Required coverage is what the run planned being covered: no generation of it ended blocked, failed,
  // cancelled or stale. A run that planned nothing because every unit it would plan already stands
  // published has lost nothing, and a stage whose plan found nothing is reported as such separately —
  // the registry's own distinction between "no producer" and "producer found nothing".
  const lostStates: readonly UnitState[] = ['blocked', 'failed', 'cancelled', 'stale', 'skipped'];
  const lost = units.filter((unit) => lostStates.includes(unit.state));
  const outcomes = snapshot?.producerOutcomes ?? await readProducerOutcomes(orchestrator.database, { runId });
  return { runnable, inFlight, waiting, coverageMet: lost.length === 0 && outcomes.every((one) => producerSucceeded(one.outcome)) };
}

/** What one settlement of a run did. */
export interface RunSettleOutcome {
  readonly run: RunRecord;
  readonly outcome: 'succeeded' | 'completed-partial' | 'paused' | 'cancelled' | 'blocked' | 'failed' | 'waiting' | 'unchanged';
  readonly evidence: RunEvidence;
  readonly refusal?: { readonly code: string; readonly reason: string };
}

/**
 * Settles one run: a run with nothing runnable, in flight or waiting finishes,
 * with its required coverage met or not; a pausing run whose work drained is
 * paused; a cancelling run whose work drained is cancelled. The chain of runs is
 * settled to quiescent when its run reached a terminal state and nothing is
 * outstanding. Nothing is settled while work stands, which is the whole point of
 * the guards behind them.
 */
/**
 * A run that ended leaves no generation waiting. Every unit the run did not
 * finish becomes skipped, with the failed unit it waited on in its reason; the
 * publication of every unit that did finish stays done.
 */
export type RunControlEligibility = (tx: OwnerTransaction) => Promise<boolean>;

class RunControlClaimLapsed extends Error {
  constructor(runId: string) { super(`the queue's claim on run "${runId}" lapsed or was handed to another attempt`); }
}

/** Graph writes attach their location and preserve the refusal as the cause. */
export function runControlClaimLapsed(error: unknown): RunControlClaimLapsed | undefined {
  while (error instanceof Error) {
    if (error instanceof RunControlClaimLapsed) return error;
    error = error.cause;
  }
  return undefined;
}

async function checkControlEligibility(tx: OwnerTransaction, runId: string, eligible?: RunControlEligibility): Promise<void> {
  if (eligible !== undefined && !(await eligible(tx))) throw new RunControlClaimLapsed(runId);
}

async function controlWrite<T>(orchestrator: RunCleanupContext, runId: string, apply: (tx: OwnerTransaction, events: FillProgressEvent[]) => Promise<T>, afterCommit?: (result: T) => void): Promise<T> {
  const events: FillProgressEvent[] = [];
  const result = await writeOrchestration(orchestrator.database, async tx => {
    if (await readRunIn(tx, runId)) await lockFillScope(tx, runId);
    return await apply(tx, events);
  });
  afterCommit?.(result);
  for (const event of events) await orchestrator.sink?.(event);
  return result;
}

async function controlEvidenceIn(tx: SqlExecutor, orchestrator: RunCleanupContext, runId: string): Promise<RunEvidence> {
  const units = await readRunUnitsIn(tx, runId);
  const producerOutcomes = await readProducerOutcomesIn(tx, { runId });
  return await runEvidence(orchestrator, runId, async () => ({ units, producerOutcomes }));
}

async function skipOutstandingUnits(orchestrator: RunCleanupContext, run: RunRecord, reason: string, eligible?: RunControlEligibility): Promise<readonly string[]> {
  const units = await readRunUnits(orchestrator.database, run.runId);
  // The units the run did not finish are filtered before any lock is taken: a run of thousands of units would
  // otherwise read its whole unit set once per unit, under the fill's own lock, and the settlement of a run whose
  // units are all published would cost the square of the run's size (ALX-2118).
  const candidates = units.filter(unit => !isFinalUnitState(unit.state));
  if (candidates.length === 0) return [];
  const failed = units.find(unit => unit.state === 'failed');
  const cause = failed ? failedUnitSkipCause(failed.unitId, failed.generation) : reason;
  const skipped: string[] = [];
  await controlWrite(orchestrator, run.runId, async (tx, events) => {
    const currentRun = await readRunIn(tx, run.runId);
    if (!currentRun) return;
    await checkControlEligibility(tx, run.runId, eligible);
    if (currentRun.state === 'running') {
      // The run's own evidence is read once, under the lock: it answers for the run and not for a candidate, so
      // reading it per candidate would say the same thing every time.
      const evidence = await controlEvidenceIn(tx, orchestrator, run.runId);
      if (evidence.runnable + evidence.inFlight + evidence.waiting > 0) return;
    }
    for (const candidate of candidates) {
      // The generation the candidate named is the one that is skipped, and only if it still stands: a generation
      // that was replaced or finished in the meantime is left alone.
      const unit = await readUnitIn(tx, candidate.unitId);
      if (!unit || unit.generation !== candidate.generation || isFinalUnitState(unit.state)) continue;
      const at = orchestrator.clock();
      const step = await advanceUnitIn(tx, { unitId: unit.unitId, event: { type: 'skip', at, cause } });
      if (!step.ok) continue;
      events.push(await appendProgressIn(tx, { runId: run.runId, at, stage: unit.stageId, unitId: unit.unitId, generation: unit.generation, kind: 'unit-skipped', summary: `${unit.unitId} is skipped: ${cause}` }));
      skipped.push(unit.unitId);
    }
  });
  return skipped;
}

async function settleRun(orchestrator: RunControlContext, options: { readonly runId: string; readonly eligible?: RunControlEligibility }, _state?: RunStateReader): Promise<RunSettleOutcome> {
  const snapshot = _state === undefined ? await readRunStateSnapshot(orchestrator.database, options.runId, { waitingChildren: false }) : await _state();
  if (!snapshot.run) raise(`no run ${options.runId} is recorded`);
  const pending = { run: snapshot.run, evidence: await runEvidence(orchestrator, options.runId, async () => snapshot) };
  if (pending.run.state === 'running' && pending.evidence.runnable + pending.evidence.inFlight + pending.evidence.waiting > 0) {
    const current = await writeOrchestration(orchestrator.database, tx => lockRunSnapshotIn(tx, snapshot));
    if (current) return { ...pending, outcome: 'waiting' };
  }
  if (pending.run.state === 'running' && pending.evidence.runnable + pending.evidence.inFlight + pending.evidence.waiting === 0) {
    await skipOutstandingUnits(orchestrator, pending.run, pending.evidence.coverageMet ? 'the run succeeded' : 'the run ended partially', options.eligible);
  }
  const result = await controlWrite<RunSettleOutcome>(orchestrator, options.runId, async (tx, events) => {
    const run = await readRunIn(tx, options.runId);
    if (!run) raise(`no run ${options.runId} is recorded`);
    await checkControlEligibility(tx, run.runId, options.eligible);
    const evidence = await controlEvidenceIn(tx, orchestrator, run.runId);
    if (isFinalRunState(run.state)) return { run, outcome: 'unchanged', evidence };
    const at = orchestrator.clock();
    const nothingOutstanding = evidence.runnable + evidence.inFlight + evidence.waiting === 0;
    let event: Parameters<typeof advanceRunIn>[1]['event'];
    let kind: ProgressKind;
    let summary: string;
    let outcome: 'succeeded' | 'completed-partial' | 'paused' | 'cancelled' | 'blocked' | 'failed' | 'waiting' | 'unchanged';
    if (run.state === 'running' && nothingOutstanding) {
      // A run whose plan stopped at its own unit bound is never a whole success (madarch-huq3.2): the units the bound left
      // out are uncovered work, and the reason names the bound, the units it took and the ones it left.
      const bounds = await readRunBoundsIn(tx, run.runId);
      const bounded = bounds.leftOutUnits > 0;
      const covered = evidence.coverageMet && !bounded;
      // The run machine's own guard reads the evidence: a plan that stopped at its bound is uncovered work.
      const settled = covered ? evidence : { ...evidence, coverageMet: false };
      const boundWords = `its plan stopped at the bound of ${bounds.maxUnits ?? bounds.plannedUnits + bounds.leftOutUnits} units: ${bounds.plannedUnits} planned, ${bounds.leftOutUnits} left out`;
      const noPublished = !covered
        && !(await readRunUnitsIn(tx, run.runId)).some(unit => unit.state === 'published')
        && !(await readRunInheritedUnitsIn(tx, run.runId)).some(unit => unit.state === 'published');
      event = covered ? { type: 'complete', at, evidence: settled } : noPublished ? { type: 'fail', at, cause: 'no-units-published', detail: 'the run published no unit' } : { type: 'complete-partial', at, evidence: settled };
      kind = covered ? 'run-completed' : noPublished ? 'run-failed' : 'run-completed-partial';
      summary = covered ? 'the run succeeded with its required coverage met' : noPublished ? 'the run failed: no unit published' : `the run completed partially: ${bounded ? boundWords : 'some planned work is not covered'}`;
      outcome = covered ? 'succeeded' : noPublished ? 'failed' : 'completed-partial';
    } else if (run.state === 'pausing' && evidence.inFlight + evidence.waiting === 0) {
      event = { type: 'drain', at, evidence }; kind = 'run-paused'; summary = 'the run paused after its active work drained'; outcome = 'paused';
    } else if (run.state === 'cancelling' && nothingOutstanding) {
      event = { type: 'drained', at, evidence }; kind = 'run-cancelled'; summary = 'the run is cancelled and nothing it planned stands in flight'; outcome = 'cancelled';
    } else return { run, outcome: ['running','pausing','cancelling'].includes(run.state) ? 'waiting' : 'unchanged', evidence };
    const step = await advanceRunIn(tx, { runId: run.runId, event });
    if (!step.ok) return { run, outcome: 'waiting', evidence, refusal: { code: step.refusal.code, reason: step.refusal.reason } };
    if (outcome === 'paused') await orchestrator.operations?.setRunState?.(run.runId, 'paused', tx);
    events.push(await appendProgressIn(tx, { runId: run.runId, at, stage: '', unitId: '', generation: null, kind, summary }));
    return { run: step.record, outcome, evidence };
  });
  if (isFinalRunState(result.run.state)) {
    stopHeartbeat(orchestrator);
    await skipOutstandingUnits(orchestrator, result.run, `the run ended ${runPhaseOf(result.run.state)}`, options.eligible);
    await settleChain(orchestrator, result.run.runId, result.evidence, options.eligible);
  }
  return result;
}

/** Settles the product's chain to quiescent once its run finished and nothing is outstanding. */
async function settleChain(orchestrator: RunCleanupContext, runId: string, _evidence: RunEvidence, eligible?: RunControlEligibility): Promise<void> {
  await controlWrite(orchestrator, runId, async tx => {
    const chain = await readChainRecordIn(tx, orchestrator.product);
    const run = await readRunIn(tx, runId);
    if (!chain || chain.state !== 'active' || chain.context.activeRunId !== runId || !run || !isFinalRunState(run.state)) return;
    await checkControlEligibility(tx, runId, eligible);
    const evidence = await controlEvidenceIn(tx, orchestrator, runId);
    await advanceChainIn(tx, { product: orchestrator.product, event: { type: 'settle', at: orchestrator.clock(), evidence } });
  });
}

/** Durable cancellation and settlement need no registry, source, queue or executor. */
export type RunControlContext = Pick<FillOrchestrator, 'database' | 'product' | 'clock' | 'authority' | 'sink'> & {readonly operations:Pick<UnitOperations,'setRunState'>} & { readonly heartbeat?: FillOrchestrator['heartbeat'] };

/**
 * What ending a run touches, and all it needs (ALX-2024): the rows the run's own machine writes, the product whose chain
 * follows it, the clock its events are stamped with and the sink that hears them. A caller that ends a run it did not
 * build — the fill role, the api's own poll, the fill's own failed attempt — holds these and nothing else.
 */
export type RunCleanupContext = Pick<FillOrchestrator, 'database' | 'product' | 'clock'> & { readonly sink?: FillOrchestrator['sink'] };

/** What one cancellation did. */
export interface CancelOutcome {
  readonly run: RunRecord;
  readonly cancelledUnits: readonly string[];
  /** The generations the machine refused to cancel, each with its own words. */
  readonly refused: readonly UnitRefusal[];
  readonly settlement: RunSettleOutcome;
  readonly lapsed: boolean;
}

/**
 * Cancels one run: the persisted intent first (the run enters `cancelling` and
 * its authority is revoked), then every live generation of the run is cancelled
 * — its agent session aborted, its lease revoked and its unpublished draft
 * retracted — and the run is settled to `cancelled` when nothing is left. A
 * cancelled generation is a record: only its own run's cancellation reaches it,
 * and a publication that raced it is refused by the publication's own check.
 */
export async function cancelRun(orchestrator: RunControlContext, options: { readonly runId: string; readonly cause: string; readonly eligible?: RunControlEligibility }): Promise<CancelOutcome> {
  const cancelledUnits: string[] = [];
  const refused: UnitRefusal[] = [];
  let alreadyCancelled: RunRecord | undefined;
  try {
    await controlWrite(orchestrator, options.runId, async (tx, events) => {
      const run = await readRunIn(tx, options.runId);
      if (!run) raise(`no run ${options.runId} is recorded`);
      await checkControlEligibility(tx, run.runId, options.eligible);
      if (run.state === 'cancelled') { alreadyCancelled = run; return; }
      // A caller that decided the cancellation under this same fence — the stop of a run no queue holds — has already walked
      // the run into `cancelling`; this cancellation carries it to its end instead of refusing its own intent (ALX-2172).
      if (run.state === 'cancelling') return;
      const at = orchestrator.clock();
      const intent = await advanceRunIn(tx, { runId: run.runId, event: { type: 'cancel', at, cause: options.cause } });
      if (!intent.ok) raise(`run "${run.runId}" cannot be cancelled from ${run.state}: ${intent.refusal.reason}`);
      events.push(await appendProgressIn(tx, { runId: run.runId, at, stage: '', unitId: '', generation: null, kind: 'run-cancelling', summary: `the run is cancelling: ${options.cause}` }));
    });
    if (alreadyCancelled !== undefined) {
      const settlement = await settleRun(orchestrator, options);
      return { run: settlement.run, cancelledUnits, refused, settlement, lapsed: false };
    }
    // The run's live generations are read once, and each is re-read by its own id under the write it takes: a run of many
    // units costs one read of its units, not a whole read per unit under the fill's lock (ALX-2172).
    const candidates = (await readRunUnits(orchestrator.database, options.runId)).filter(unit => LIVE_STATES.includes(unit.state));
    const batch = await controlWrite(orchestrator, options.runId, async (tx, events) => {
      await checkControlEligibility(tx, options.runId, options.eligible);
      const cancelled: string[] = [];
      const refusals: UnitRefusal[] = [];
      const progress: Omit<FillProgressEvent, 'seq'>[] = [];
      for (const candidate of candidates) {
        const unit = await readUnitIn(tx, candidate.unitId);
        if (unit === null || unit.generation !== candidate.generation || !LIVE_STATES.includes(unit.state)) continue;
        const at = orchestrator.clock();
        const step = await advanceUnitIn(tx, { unitId: unit.unitId, event: { type: 'cancel', at, cause: options.cause } });
        if (!step.ok) { refusals.push({ unitId: candidate.unitId, code: step.refusal.code, reason: step.refusal.reason }); continue; }
        progress.push({ runId: options.runId, at, stage: unit.stageId, unitId: unit.unitId, generation: unit.generation, kind: 'unit-cancelled', summary: `${unit.unitId} is cancelled: ${options.cause}` });
        cancelled.push(candidate.unitId);
      }
      events.push(...await appendProgressBatchIn(tx, progress));
      return { cancelled, refusals };
    }, result => {
      const cancelled = new Set(result.cancelled);
      for (const candidate of candidates) {
        if (cancelled.has(candidate.unitId)) orchestrator.authority.get(authorityKey(candidate.unitId, candidate.generation))?.abort();
      }
    });
    cancelledUnits.push(...batch.cancelled);
    refused.push(...batch.refusals);
    const settlement = await settleRun(orchestrator, options);
    return { run: settlement.run, cancelledUnits, refused, settlement, lapsed: false };
  } catch (error) {
    const lapsed = runControlClaimLapsed(error);
    if (lapsed === undefined) throw error;
    const snapshot = await readRunStateSnapshot(orchestrator.database, options.runId, { waitingChildren: false });
    if (!snapshot.run) raise(`no run ${options.runId} is recorded`);
    const evidence = await runEvidence(orchestrator, options.runId, async () => snapshot);
    return { run: snapshot.run, cancelledUnits, refused, lapsed: true, settlement: { run: snapshot.run, outcome: 'unchanged', evidence, refusal: { code: 'fill-orchestrator/claim-lapsed', reason: errorText(error) } } };
  }
}

/** Asks one run to pause: it admits nothing new and is paused once its work drains. */
export async function pauseRun(orchestrator: FillOrchestrator, options: { readonly runId: string; readonly eligible?: RunControlEligibility }): Promise<RunSettleOutcome> {
  await controlWrite(orchestrator, options.runId, async (tx, events) => {
    const run = await readRunIn(tx, options.runId);
    if (!run) raise(`no run ${options.runId} is recorded`);
    if (run.state !== 'running') return;
    await checkControlEligibility(tx, run.runId, options.eligible);
    const at = orchestrator.clock();
    const intent = await advanceRunIn(tx, { runId: run.runId, event: { type: 'pause', at } });
    if (!intent.ok) raise(`run "${run.runId}" cannot pause from ${run.state}: ${intent.refusal.reason}`);
    events.push(await appendProgressIn(tx, { runId: run.runId, at, stage: '', unitId: '', generation: null, kind: 'run-paused', summary: 'the run admits no new work and waits for what runs to drain' }));
  });
  return await settleRun(orchestrator, options);
}

/** Resumes a paused run: it opens the next planning epoch, and the caller plans it again. */
export async function resumeRun(orchestrator: RunControlContext, options: ResumeRunOptions): Promise<RunRecord> {
  return await controlWrite(orchestrator, options.runId, async (tx, events) => {
    const run = await readRunIn(tx, options.runId);
    if (!run) raise(`no run ${options.runId} is recorded`);
    const setting = await readRunPauseSettingIn(tx, run.runId);
    // A duplicate click, or a job the queue retried after the run was already resumed, is answered by the record: the
    // added budget and the reopened planning epoch are applied once (owner's decision, 2026-11-30).
    if (run.state !== 'paused') {
      const alreadyApplied = setting.resumeRevision !== null && (options.revision === undefined || setting.resumeRevision >= options.revision);
      if (run.state === 'planning' || run.state === 'running') {
        if (alreadyApplied || options.revision === undefined) return run;
        raise(`${WHERE}: run "${run.runId}" stands ${run.state} and its resume was applied for revision ${String(setting.resumeRevision)}: the click at revision ${String(options.revision)} is stale and adds nothing`);
      }
      raise(`run "${run.runId}" cannot resume from ${run.state}: only a paused run continues`);
    }
    // A click made against an earlier pause is stale (review ALX-2214): the record still names the revision the last
    // resume was applied for, because a later pause does not clear it. A delayed duplicate of the first pause's click
    // therefore never raises this pause's bound and continues the run by itself. The comparison stands under the same
    // write lock as the new threshold, so nothing between the read and the write can change it.
    if (options.revision !== undefined && setting.resumeRevision !== null && options.revision <= setting.resumeRevision) {
      raise(`${WHERE}: the click at revision ${String(options.revision)} is stale: the run's resume at revision ${String(setting.resumeRevision)} already applies, and this pause is not the one it was made against`);
    }
    // The claim on the run is checked before the run's state moves: a lease that lapsed between reading the spend and this
    // transaction leaves an attempt that may no longer change the budget or lift the pause (review ALX-2214).
    await checkControlEligibility(tx, run.runId, options.eligible);
    const at = orchestrator.clock();
    let afterTokens = setting.afterTokens;
    if (options.budget !== undefined) {
      const observed = options.budget.observed;
      // A spend the agent never reported is unknown, never a zero one: no bound can be shown to stand above it.
      if (!observed.reported) raise(`${WHERE}: the run's observed spend is unknown — no agent usage was reported — so no new bound can stand above it: the run is not resumed and nothing was added`);
      if (!Number.isInteger(options.budget.addTokens) || options.budget.addTokens < 1) raise(`${WHERE}: a resume adds a whole number of tokens of 1 or more, not ${JSON.stringify(options.budget.addTokens)}`);
      const next = (setting.afterTokens ?? 0) + options.budget.addTokens;
      if (next <= observed.tokens) raise(`${WHERE}: the new pause bound ${String(next)} does not stand above the run's observed spend ${String(observed.tokens)}: add more than ${String(observed.tokens - (setting.afterTokens ?? 0))} tokens`);
      afterTokens = next;
    }
    await recordRunPauseSettingIn(tx, { runId: run.runId, afterTokens, reason: null, ...(options.revision === undefined ? {} : { resumeRevision: options.revision }) });
    const resumed = await advanceRunIn(tx, { runId: run.runId, event: { type: 'resume', at } });
    if (!resumed.ok) raise(`run "${run.runId}" cannot resume from ${run.state}: ${resumed.refusal.reason}`);
    // The budget cut releases its active generations as cancelled. Reopen their recorded plans under fresh
    // generations in the same transaction as the resume, preserving each unit's remaining retries.
    for (const unit of await readRunUnitsIn(tx, run.runId)) {
      if (unit.state !== 'cancelled') continue;
      const plan = await unitPlanIn(tx, unit.unitId, unit.generation);
      if (plan === null) raise(`cannot continue "${unit.unitId}" generation ${unit.generation} in run "${run.runId}": its plan is missing`);
      const continued = await retryGenerationIn(tx, { unitId: unit.unitId, runId: run.runId, inputsDigest: unit.inputsDigest, retries: unit.context.retriesLeft, at });
      if (!continued.ok) raise(`cannot continue "${unit.unitId}" in run "${run.runId}": ${continued.refusal.reason}`);
      await recordUnitPlanIn(tx, { ...plan, generation: continued.record.generation, at });
      events.push(await appendProgressIn(tx, { runId: run.runId, at, stage: unit.stageId, unitId: unit.unitId, generation: continued.record.generation, kind: 'unit-planned', summary: `planned ${unit.unitId} as generation ${continued.record.generation} after the budget pause` }));
    }
    // The pause control the budget — or a person — wrote is taken by this resume: a run that kept it would pause again on
    // its first step and never spend the budget it was given.
    await clearRunControlIn(tx, run.runId, 'pause');
    events.push(await appendProgressIn(tx, { runId: run.runId, at, stage: '', unitId: '', generation: null, kind: 'run-resumed', summary: afterTokens === null ? 'the run resumes and replans' : `the run resumes with a spend bound of ${String(afterTokens)} tokens and replans the scope it did not finish` }));
    return resumed.record;
  });
}

/** What one resume is asked with (owner's decision, 2026-11-30: a paused run continues with an explicit command). */
export interface ResumeRunOptions {
  readonly runId: string;
  /** The revision of the run the click was made against: a duplicate or a stale click adds nothing. */
  readonly revision?: number;
  /** The spend bound this resume raises; absent, the run continues under the bound it already had. */
  readonly budget?: ResumeBudget;
  /**
   * Whether this process still holds the run (review ALX-2214): the queue's claim is checked in the transaction that moves
   * the run, so an attempt whose lease lapsed changes no budget and lifts no pause.
   */
  readonly eligible?: RunControlEligibility;
}

/** The budget a resume adds: what the click adds, and the spend the store observes at that moment. */
export interface ResumeBudget {
  /** Tokens the click adds to the run's own pause threshold. */
  readonly addTokens: number;
  /** The run's observed spend, read from the store: the new bound must stand strictly above it. */
  readonly observed: { readonly tokens: number; readonly reported: boolean };
}

/** What ending a paused run with what it published did. */
export interface FinishPartialOutcome {
  readonly run: RunRecord;
  readonly outcome: 'completed-partial' | 'unchanged';
  /** The units the end left as records rather than work: they were never published. */
  readonly skipped: readonly string[];
  readonly refusal?: { readonly code: string; readonly reason: string };
}

/**
 * Ends one paused run with what it has (owner's decision, 2026-11-30): the same run, no new prompt to the agent, no
 * absence sweep and no withdrawn fact. Everything it published stays published, every generation it never published is
 * skipped with the reason, and the rest of its plan is reported as uncovered rather than claimed as looked for.
 */
export async function finishRunPartial(orchestrator: RunControlContext, options: { readonly runId: string; readonly revision?: number; readonly eligible?: RunControlEligibility }): Promise<FinishPartialOutcome> {
  const result = await controlWrite<FinishPartialOutcome>(orchestrator, options.runId, async (tx, events) => {
    const run = await readRunIn(tx, options.runId);
    if (!run) raise(`no run ${options.runId} is recorded`);
    // A duplicate click, and a run that already ended with what it had, are answered by the record: no second end is
    // written and no generation it left is touched again.
    if (run.state === 'completed_partial') return { run, outcome: 'completed-partial', skipped: [] };
    if (run.state !== 'paused') return { run, outcome: 'unchanged', skipped: [], refusal: { code: 'fill-orchestrator/control-refused', reason: `run "${run.runId}" stands ${run.state}, and only a paused run ends with what it has` } };
    await checkControlEligibility(tx, run.runId, options.eligible);
    const at = orchestrator.clock();
    const evidence = await controlEvidenceIn(tx, orchestrator, run.runId);
    const step = await advanceRunIn(tx, { runId: run.runId, event: { type: 'complete-partial', at, evidence } });
    if (!step.ok) return { run, outcome: 'unchanged', skipped: [], refusal: { code: step.refusal.code, reason: step.refusal.reason } };
    await orchestrator.operations?.setRunState?.(run.runId, 'completed_partial', tx);
    events.push(await appendProgressIn(tx, { runId: run.runId, at, stage: '', unitId: '', generation: null, kind: 'run-completed-partial', summary: 'the run ends with what it has published: the rest of its plan is left uncovered' }));
    return { run: step.record, outcome: 'completed-partial' as const, skipped: [] as readonly string[] };
  });
  if (result.outcome !== 'completed-partial') return result;
  // The skipped units and the chain's settlement are done on every press that answers `completed_partial`, the duplicate
  // included: an attempt cut between the run's transition and these steps leaves work a later press finishes, and a
  // repeat never touches a generation the first press already skipped (review ALX-2214).
  const skipped = await skipOutstandingUnits(orchestrator, result.run, 'the run ended with what it had published', options.eligible);
  await settleChain(orchestrator, result.run.runId, { runnable: 0, inFlight: 0, waiting: 0, coverageMet: false }, options.eligible);
  return { ...result, skipped };
}


/** Blocks one run with the starvation path that stopped it. */
async function blockRun(orchestrator: FillOrchestrator, options: { readonly runId: string; readonly reason: string }): Promise<RunSettleOutcome> {
  const result = await controlWrite<RunSettleOutcome>(orchestrator, options.runId, async (tx, events) => {
    const run = await readRunIn(tx, options.runId);
    if (!run) raise(`no run ${options.runId} is recorded`);
    const evidence = await controlEvidenceIn(tx, orchestrator, run.runId);
    const at = orchestrator.clock();
    const step = await advanceRunIn(tx, { runId: run.runId, event: { type: 'block', at, starvationPath: options.reason } });
    if (!step.ok) return { run, outcome: 'unchanged', evidence, refusal: { code: step.refusal.code, reason: step.refusal.reason } };
    events.push(await appendProgressIn(tx, { runId: run.runId, at, stage: '', unitId: '', generation: null, kind: 'run-blocked', summary: `the run is blocked: ${options.reason}` }));
    return { run: step.record, outcome: 'blocked', evidence };
  });
  if (result.outcome === 'blocked') {
    await skipOutstandingUnits(orchestrator, result.run, `the run is blocked: ${options.reason}`);
    await settleChain(orchestrator, result.run.runId, result.evidence);
  }
  return result;
}


/** One named step the machine refused on one unit generation, with the machine's own words. */
interface UnitRefusal {
  readonly unitId: string;
  readonly code: string;
  readonly reason: string;
}

/** One generation the sweep found stale, with what moved. */
interface StaleUnit {
  readonly unitId: string;
  readonly generation: number;
  readonly replacement: number;
  readonly cause: string;
}

/**
 * Marks what moved, and opens the generation that replaces it — the run's own units, and the product's
 * published generations this run did not plan (decision 0026, "Updates").
 *
 * The run's own units are swept as they were: a generation whose named inputs and versions no longer
 * hash the same, or a published generation whose recorded reads no longer answer the same — an empty
 * read that became non-empty included, a span's bytes at the run's own pin included — is invalidated
 * and its replacement generation opened.
 *
 * **A commit propagates over the graph's edges.** The stages that published in this run moved the facts
 * they produce; a published generation of another run whose stage consumes one of those kinds stands for
 * facts that may have moved under it, so it is rechecked by the same cache key and, where the key moved,
 * replaced into this run — which is what makes an update rerun exactly the units a change reaches. A
 * generation whose stage this run does not run is left as its record: a stage a product disabled is not
 * work this run owes. A published generation stays an immutable record, marked stale and linked to its
 * replacement.
 */
/** What one staleness sweep did: the generations it replaced, and the steps the machine refused. */
interface StaleSweep {
  readonly invalidated: readonly StaleUnit[];
  readonly refused: readonly UnitRefusal[];
}

export async function invalidateStaleUnits(orchestrator: FillOrchestrator, options: { readonly runId: string }, state?: RunStateReader): Promise<StaleSweep> {
  const database = orchestrator.database;
  const at = orchestrator.clock();
  const run = (state === undefined ? await readRun(database, options.runId) : (await state()).run);
  if (run === null) raise(`no run ${options.runId} is recorded`);
  const plans = await runPlans(orchestrator, run.runId);
  const stale: StaleUnit[] = [];
  const refused: UnitRefusal[] = [];
  /** Opens the replacement of one generation the sweep found stale, and records what it replaced. */
  const replace = async (unit: UnitRecord, plan: UnitPlanRecord, key: CacheKeyParts, cause: string): Promise<void> => {
    const { digest, versions } = key;
    let stored: FillProgressEvent | undefined;
    const result = await writeOrchestration(database, async tx => {
      await lockFillScope(tx, run.runId);
      const current = await readUnitIn(tx, unit.unitId);
      if (current?.generation !== unit.generation || current.state !== unit.state || current.inputsDigest !== unit.inputsDigest) return null;
      const invalidated = await advanceUnitIn(tx, { unitId: unit.unitId, actingRunId: run.runId, event: { type: 'invalidate', at, replacement: unit.generation + 1, cause } });
      if (!invalidated.ok) return invalidated;
      const replaced = await replaceStaleGenerationIn(tx, { unitId: unit.unitId, runId: run.runId, inputsDigest: digest, retries: orchestrator.limits.retries, at });
      if (!replaced.ok) raise(`generation ${unit.generation} of "${unit.unitId}" went stale yet its replacement ${unit.generation + 1} was refused: ${replaced.refusal.reason}`);
      await recordUnitPlanIn(tx, {
        unitId: unit.unitId, generation: replaced.record.generation, runId: run.runId, stageId: unit.stageId,
        stageUnitId: plan.stageUnitId, scope: plan.scope, stagePosition: plan.stagePosition, planPosition: plan.planPosition, at,
        cacheVersions: versions,
      });
      stored = await appendProgressIn(tx, { runId: run.runId, at, stage: unit.stageId, unitId: unit.unitId, generation: unit.generation, kind: 'unit-stale', summary: `${unit.unitId} went stale (${cause}); generation ${replaced.record.generation} replaces it` });
      return replaced;
    });
    if (stored !== undefined) await orchestrator.sink?.(stored);
    if (result === null) return;
    if (!result.ok) {
      refused.push({ unitId: unit.unitId, code: result.refusal.code, reason: result.refusal.reason });
      return;
    }
    stale.push({ unitId: unit.unitId, generation: unit.generation, replacement: result.record.generation, cause });
  };

  const own = (state === undefined ? await readRunUnits(database, run.runId) : (await state()).units);
  const currentStamp = await readStoreStamp(database);
  const existingSweep = runSweepStates.get(orchestrator)?.get(run.runId);
  const sweep = existingSweep ?? sweepStateFor(orchestrator, run.runId, await readRunStartSequence(database, run.runId));

  for (const unit of own) {
    if (!LIVE_STATES.includes(unit.state) && unit.state !== 'published') continue;
    const plan = plans.get(unit.unitId);
    if (plan === undefined || addressedCheckProducer(plan.stageUnitId) !== plan.stageUnitId) continue;
    if (unit.state === 'published') {
      const unitKey = `${unit.unitId}@${String(unit.generation)}`;
      if (sweep.checkedOwn.get(unitKey) === currentStamp) continue;
      // Every part of the key: the inputs and versions, and every read the publication recorded.
      const verdict = await generationFresh(orchestrator, unit, undefined, plan.generation === unit.generation ? plan : undefined);
      if (verdict.fresh) {
        sweep.checkedOwn.set(unitKey, currentStamp);
        continue;
      }
      await replace(unit, plan, verdict.key, verdict.cause);
      continue;
    }
    // A generation an attempt still holds, or one waiting for a retry: its named inputs and the versions decide,
    // because its reads are a previous attempt's and the attempt that runs next reads again.
    const key = await cacheKeyOf(orchestrator, unit, plan);
    if (key.digest === unit.inputsDigest) continue;
    await replace(unit, plan, key, movedKeyReason(plan, key, unit.inputsDigest));
  }

  // A run's finalizing barrier stands on the root generations it confirmed. When one of those roots moved on to
  // another generation — replaced in this sweep, or by an earlier pass — the published barrier never saw that
  // generation's work, so it is replaced too and runs again once the new root settles. Without this the barrier
  // stays `published` over a root whose deferred work no finalizer would ever read.
  for (const unit of own) {
    if (unit.state !== 'published') continue;
    const plan = plans.get(unit.unitId);
    if (plan === undefined) continue;
    if (stageOf(orchestrator, unit.stageId).unitScheduling?.(plan.stageUnitId, plan.scope)?.reuseAcrossRuns !== false) continue;
    const confirmed = await readConfirmedRoots(database, unit.unitId, unit.generation);
    if (confirmed.length === 0) continue;
    const moved: string[] = [];
    for (const root of confirmed) {
      const current = await readUnit(database, root.unitId);
      if (current !== null && current.generation !== root.generation) moved.push(`${root.unitId} generation ${root.generation} is now ${current.generation}`);
    }
    if (moved.length === 0) continue;
    await replace(unit, plan, { digest: unit.inputsDigest, versions: stageCacheVersions(stageOf(orchestrator, unit.stageId)) }, `the roots it finalized moved: ${moved.join('; ')}`);
  }

  // What a commit reaches over the graph's edges: advance propagation once per confirmed batch of newly
  // published units, narrowed to consumer generations whose recorded reads intersect the actual graph delta
  // (conservatively keeping units with zero reads, empty reads, or broad/unrestrictable reads).
  for (const { unit, plan } of await propagatedUnits(orchestrator, { runId: run.runId, own, plans, sweep, currentStamp })) {
    const verdict = await generationFresh(orchestrator, unit, undefined, plan);
    if (verdict.fresh) continue;
    // A generation whose plan row is gone is replaced too, under the plan its unit's own record names:
    // nothing the change reached is skipped in silence, whatever its store holds.
    const resolved = plan ?? {
      unitId: unit.unitId, generation: unit.generation, runId: unit.runId, stageId: unit.stageId,
      stageUnitId: unit.scopeKey, scope: unit.scopeKey, stagePosition: 0, planPosition: 0, plannedAt: unit.updatedAt,
    };
    await replace(unit, resolved, verdict.key, `the change this run published reached it: ${verdict.cause}`);
  }
  return { invalidated: stale, refused };
}

/**
 * The published generations of the product that this run did not plan and that the confirmed delta batch
 * published since the previous sweep can reach (decision 0026, "Updates").
 */
async function propagatedUnits(
  orchestrator: FillOrchestrator,
  options: {
    readonly runId: string;
    readonly own: readonly UnitRecord[];
    readonly plans: ReadonlyMap<string, UnitPlanRecord>;
    readonly sweep: RunSweepState;
    readonly currentStamp: string;
  },
): Promise<readonly { readonly unit: UnitRecord; readonly plan: UnitPlanRecord | null }[]> {
  const graph = await currentGraph(orchestrator, options.runId);
  const newlyPublished = options.own.filter((unit) =>
    unit.state === 'published' && !options.sweep.propagated.has(`${unit.unitId}@${String(unit.generation)}`),
  );
  if (newlyPublished.length === 0) return [];
  const sinceSeq = options.sweep.lastDeltaSeq;
  for (const unit of newlyPublished) options.sweep.propagated.add(`${unit.unitId}@${String(unit.generation)}`);
  options.sweep.lastDeltaSeq = options.currentStamp;

  const movedKinds = new Set<string>();
  for (const stageId of new Set(newlyPublished.map((unit) => unit.stageId))) {
    for (const produced of stageOf(orchestrator, stageId).produces) movedKinds.add(produced.kind);
  }
  if (movedKinds.size === 0) return [];
  const consumerStages = new Set<string>();
  for (const stageId of graph.order) {
    const stage = orchestrator.registry.get(stageId);
    if (stage === undefined) continue;
    const consumed = [...stage.consumes.required, ...stage.consumes.optional].map((entry) => entry.capability);
    if (consumed.some((kind) => movedKinds.has(kind))) consumerStages.add(stageId);
  }
  if (consumerStages.size === 0) return [];

  const delta = await readGraphDeltaSince(orchestrator.database, sinceSeq);
  let published: readonly UnitRecord[];
  if (!delta.hasDomainWrites) {
    const allNoOpPublications = newlyPublished.every((unit) => {
      const plan = options.plans.get(unit.unitId);
      const isBarrier = plan !== undefined && stageOf(orchestrator, unit.stageId).unitScheduling?.(plan.stageUnitId, plan.scope)?.reuseAcrossRuns === false;
      return isBarrier || (unit.outcome !== undefined && ['unchanged', 'empty', 'inapplicable'].includes(unit.outcome));
    });
    if (allNoOpPublications) return [];
    // Conservative fallback when a producer published without domain graph assertions (e.g. external/in-memory reads).
    published = await readProductUnits(orchestrator.database, {
      product: orchestrator.product,
      state: 'published',
      stages: [...consumerStages],
    });
  } else {
    published = await readAffectedProductUnits(orchestrator.database, {
      product: orchestrator.product,
      state: 'published',
      stages: [...consumerStages],
      delta,
    });
  }
  const ownIds = new Set(options.own.map((unit) => unit.unitId));
  const candidates = published.filter((unit) => !ownIds.has(unit.unitId) && consumerStages.has(unit.stageId) && addressedCheckProducer(unit.scopeKey) === unit.scopeKey);
  if (candidates.length === 0) return [];
  const plans = await readUnitPlans(
    orchestrator.database,
    candidates.map((unit) => ({ unitId: unit.unitId, generation: unit.generation })),
  );
  return candidates.map((unit, index) => ({ unit, plan: plans[index] ?? null }));
}

/** What the human-edit guard answered for one stage. */
type StageGuardVerdict = 'clean' | 'conflict' | 'nothing-to-guard';

interface StageGuardOutcome {
  readonly outcome: StageGuardVerdict;
  /** The generations the guard could not mark stale, each with the machine's own words. */
  readonly refused: readonly UnitRefusal[];
}

/**
 * Passes one stage's published units through the human-edit guard the landed
 * runtime keeps: a stage a person edited is never overwritten, so its published
 * generations go stale and the run waits for that person's review rather than
 * publishing over them.
 */
async function guardStage(orchestrator: FillOrchestrator, options: { readonly runId: string; readonly stageId: string }, state?: RunStateReader): Promise<StageGuardOutcome> {
  const guard = orchestrator.guard;
  if (guard === undefined) return { outcome: 'nothing-to-guard', refused: [] };
  const database = orchestrator.database;
  const at = orchestrator.clock();
  const units = ((state === undefined ? await readRunUnits(database, options.runId) : (await state()).units)).filter((unit) => unit.stageId === options.stageId && unit.state === 'published');
  if (units.length === 0) return { outcome: 'nothing-to-guard', refused: [] };
  if ((await guard.check({ stageId: options.stageId, units, at })) === 'clean') return { outcome: 'clean', refused: [] };
  const refused: UnitRefusal[] = [];
  for (const unit of units) {
    const invalidated = await advanceUnitWithProgress(orchestrator, {
      unitId: unit.unitId,
      actingRunId: options.runId,
      event: { type: 'invalidate', at, replacement: unit.generation + 1, cause: 'human-edit-wins: the stage was edited by a person' },
    }, { runId: options.runId, at, stage: unit.stageId, unitId: unit.unitId, generation: unit.generation, kind: 'unit-stale', summary: `${unit.unitId} is stale: a person edited the stage, so the published generation is not overwritten` });
    if (!invalidated.ok) {
      refused.push({ unitId: unit.unitId, code: invalidated.refusal.code, reason: invalidated.refusal.reason });
      continue;
    }

  }
  return { outcome: 'conflict', refused };
}

// ---------------------------------------------------------------------------------------------
// One scheduler pass, and the loop a host runs
// ---------------------------------------------------------------------------------------------

/** One part of a scheduler pass whose wall time is measured, and the times of every part. */
type SchedulerPhase = 'read' | 'sweep' | 'evidence' | 'replan' | 'admit' | 'guard' | 'stale' | 'settle';
type SchedulerPhases = Readonly<Record<SchedulerPhase, number>>;

/** What one scheduler pass did. */
interface SchedulerOutcome {
  /** The run as it stands after the pass. */
  readonly run: RunRecord;
  readonly admitted: number;
  /** Units that are ready for a worker in the settlement snapshot. */
  readonly ready: number;
  readonly swept: number;
  /** The generations the pass found stale and replaced. */
  readonly stale: number;
  readonly settlement: RunSettleOutcome;
  /** Every named step the machine refused in this pass, so nothing is dropped in silence. */
  readonly refused: readonly UnitRefusal[];
  /** True when the pass changed something: a unit was admitted, swept, planned or the run settled. */
  readonly moved: boolean;
  /** The stages the human-edit guard found edited in this pass. */
  readonly guarded: readonly string[];
  /** The units the pass's planning wave inherited (madarch-tzte.26.3), beside `planRun`'s own. */
  readonly reused: readonly string[];
  /** The stages whose plan found a producer's inputs but nothing in them, in this pass's wave. */
  readonly foundNothing: readonly string[];
  /** How many units the run held when the pass began. */
  readonly units: number;
  /** The wall time of the whole pass. */
  readonly ms: number;
  /** The wall time of each part of the pass. */
  readonly phases: SchedulerPhases;
}

/**
 * The stage outputs a guard already passed, by the published generations it saw:
 * one set of published generations is guarded once, and a stage that published
 * again — a replacement generation, a second run — is guarded again, so a person's
 * later edit is seen rather than remembered away.
 */
const guardedOutputs = new WeakMap<FillOrchestrator, Set<string>>();

/** What one stage's guard is remembered by: the stage and the published generations it passed on. */
function guardKey(stageId: string, units: readonly UnitRecord[]): string {
  return `${stageId}:${units.map((unit) => `${unit.unitId}/${unit.generation}`).sort(byCodePoint).join(',')}`;
}

/**
 * One pass of the scheduler: it reads the person's pause or stop, sweeps what
 * time ended, admits what the slots take, passes a finished stage through the
 * human-edit guard and settles the run. It never sleeps and never blocks on an
 * agent: a host runs it beside its workers, and a test runs it by hand.
 */
export async function schedulerPass(orchestrator: FillOrchestrator, options: { readonly runId: string; readonly eligible?: RunControlEligibility }): Promise<SchedulerOutcome> {
  const database = orchestrator.database;
  const startedAt = performance.now();
  let marked = startedAt;
  const phases: Record<SchedulerPhase, number> = { read: 0, sweep: 0, evidence: 0, replan: 0, admit: 0, guard: 0, stale: 0, settle: 0 };
  const tick = (phase: SchedulerPhase): void => { const now = performance.now(); phases[phase] += now - marked; marked = now; };
  const elapsed = (): number => performance.now() - startedAt;
  // Reuse decoded records only while the committed graph stamp still stands.
  let cached: RunStateSnapshot | undefined;
  const state: RunStateReader = async () => {
    cached = await readRunStateSnapshot(database, options.runId, cached === undefined ? {} : { previous: cached, waitingChildren: false });
    return cached;
  };
  const initial = await state();
  let run = initial.run;
  if (run === null) raise(`no run ${options.runId} is recorded`);

  if (['succeeded', 'completed_partial', 'blocked', 'failed', 'cancelled', 'paused'].includes(run.state)) {
    stopHeartbeat(orchestrator);
    const settlement = await settleRun(orchestrator, options, state);
    tick('settle');
    return { run: settlement.run, admitted: 0, ready: 0, swept: 0, stale: 0, settlement, refused: [], moved: false, guarded: [], reused: [], foundNothing: [], units: 0, ms: elapsed(), phases: { ...phases } };
  }
  const control = await orchestrator.control(run.runId, options.eligible !== undefined);
  if (control === 'stopped' || run.state === 'cancelling') {
    const cancelled = await cancelRun(orchestrator, { ...options, cause: 'the person stopped the run' });
    if (cancelled.run.state === 'cancelled' && control === 'stopped' && options.eligible === undefined) await clearRunControl(database, run.runId, 'stop');
    tick('read');
    const refusal = cancelled.settlement.refusal;
    return { run: cancelled.run, admitted: 0, ready: 0, swept: cancelled.cancelledUnits.length, stale: 0, settlement: cancelled.settlement, refused: cancelled.lapsed && refusal ? [{ unitId: '', ...refusal }] : cancelled.refused, moved: !cancelled.lapsed && (cancelled.run.state === 'cancelled' || cancelled.cancelledUnits.length > 0 || control === 'stopped'), guarded: [], reused: [], foundNothing: [], units: 0, ms: elapsed(), phases: { ...phases } };
  }
  if (control === 'paused' && run.state === 'running') {
    const settlement = await pauseRun(orchestrator, options);
    tick('read');
    return { run: settlement.run, admitted: 0, ready: 0, swept: 0, stale: 0, settlement, refused: [], moved: true, guarded: [], reused: [], foundNothing: [], units: 0, ms: elapsed(), phases: { ...phases } };
  }
  // The run's size, for the pass timing: a count is what tells a pass that costs what it does from one
  // that costs what the run holds. The ordinary graph supplies the run-unit membership.
  const unitsInRun = initial.units.length;
  tick('read');

  const swept = await sweepUnits(orchestrator, { runId: run.runId }, async () => initial);
  tick('sweep');
  // A stage that planned no unit and whose producers have published since plans
  // here (madarch-tzte.26.3), before the pass admits anything: the units the
  // re-planning names stand in this pass's admission, in the stage order the
  // plan rows record. The run is quiet when the re-planning is due — a plan is
  // answered from the publications of the whole run, not from whichever stage
  // published last — and a run that stands planning is answered whatever it
  // holds, for its epoch is the one a crash between the re-planning step and
  // its planning left open. A run-level refusal stands in the pass's refusals,
  // so nothing is dropped in silence.
  const evidenceSnapshot = await state();
  const quiet = await runEvidence(orchestrator, run.runId, async () => evidenceSnapshot);
  tick('evidence');
  const wave = quiet.runnable === 0 && quiet.inFlight === 0 && quiet.waiting === 0 || run.state === 'planning'
    ? await replanAfterPublications(orchestrator, { runId: run.runId }, state)
    : { outcome: 'planned' as const, planned: false, run, units: [], reused: [], foundNothing: [] };
  tick('replan');
  const admission = await admitUnits(orchestrator, { runId: run.runId }, state);
  tick('admit');
  const refused: UnitRefusal[] = [
    ...swept.refused,
    ...wave.outcome === 'refused' ? [{ unitId: '', code: wave.code, reason: wave.reason }] : [],
    ...admission.refused,
  ];
  run = admission.run;
  const waveReused = wave.outcome === 'planned' ? wave.reused : [];
  const waveFoundNothing = wave.outcome === 'planned' ? wave.foundNothing : [];

  // A stage whose units are all published passes through the human-edit guard once per process.
  const guarded: string[] = [];
  if (orchestrator.guard !== undefined) {
    const graph = await currentGraph(orchestrator, run.runId);
    const units = (await state()).units;
    for (const stageId of graph.order) {
      const stageUnits = units.filter((unit) => unit.stageId === stageId);
      if (stageUnits.length === 0 || !stageUnits.every((unit) => unit.state === 'published')) continue;
      const key = guardKey(stageId, stageUnits);
      const seen = guardedOutputs.get(orchestrator) ?? new Set<string>();
      guardedOutputs.set(orchestrator, seen);
      if (seen.has(key)) continue;
      seen.add(key);
      const verdict = await guardStage(orchestrator, { runId: run.runId, stageId }, state);
      refused.push(...verdict.refused);
      if (verdict.outcome === 'conflict') {
        guarded.push(stageId);
        const blocked = await blockRun(orchestrator, { runId: run.runId, reason: `human-edit-wins: the published output of stage ${stageId} was edited by a person, and the run waits for that review` });
        tick('guard');
        return { run: blocked.run, admitted: admission.admittedNow, ready: 0, swept: swept.swept.length, stale: 0, settlement: blocked, refused, moved: true, guarded, reused: waveReused, foundNothing: waveFoundNothing, units: unitsInRun, ms: elapsed(), phases: { ...phases } };
      }
    }
  }
  tick('guard');

  // A run that would settle first asks whether what it published still stands: the staleness recheck
  // (a recorded read that moved, an input that moved) runs when nothing else is outstanding, which is
  // the moment its own work is meant to be complete, and its cost is bounded by that.
  const staleSnapshot = await state();
  const beforeStale = staleSnapshot === evidenceSnapshot ? quiet : await runEvidence(orchestrator, run.runId, async () => staleSnapshot);
  tick('evidence');
  let stale: StaleSweep = { invalidated: [], refused: [] };
  if (beforeStale.runnable === 0 && beforeStale.inFlight === 0 && beforeStale.waiting === 0) {
    stale = await invalidateStaleUnits(orchestrator, { runId: run.runId }, state);
    refused.push(...stale.refused);
  }
  tick('stale');
  const settlement = await settleRun(orchestrator, options, state);
  tick('settle');
  return {
    run: settlement.run,
    admitted: admission.admittedNow,
    ready: countIn((cached ?? staleSnapshot).units, ['ready']),
    swept: swept.swept.length,
    stale: stale.invalidated.length,
    settlement,
    refused,
    moved: admission.admittedNow > 0 || admission.blockedNow > 0 || admission.checksPlanned > 0 || swept.swept.length > 0 || stale.invalidated.length > 0 || (wave.outcome === 'planned' && wave.planned) || (settlement.outcome !== 'waiting' && settlement.outcome !== 'unchanged'),
    guarded,
    reused: waveReused,
    foundNothing: waveFoundNothing,
    units: unitsInRun,
    ms: elapsed(),
    phases: { ...phases },
  };
}

/** The states a run ended in: nothing further happens to it. */
export const TERMINAL_RUN_STATES = FINAL_RUN_STATES;

/**
 * The run states a unit of which a later run may take up again: the run ended and nothing of it is in flight. A
 * `paused` run is not one of them — it is resumed as it was, so its units stay its own.
 */
const ENDED_RUN_STATES: readonly string[] = FINAL_RUN_STATES;

/** What one driven run ended as. */
export interface DriveOutcome {
  readonly run: RunRecord;
  readonly passes: number;
  readonly work: number;
  /** True when the run ended or drained to paused; false when the loop ran out of passes or of progress. */
  readonly settled: boolean;
  /** Why the loop stopped, when it stopped without settling the run. */
  readonly stoppedBecause?: string;
  /** The units the run's planning waves inherited (madarch-tzte.26.3), beside `planRun`'s own. */
  readonly reused: readonly string[];
  /** The stages whose plan found a producer's inputs but nothing in them, across the run's waves. */
  readonly foundNothing: readonly string[];
  /** The run-level refusals the passes' re-planning ended on (madarch-tzte.26.3), oldest first. */
  readonly refused: readonly { readonly code: string; readonly reason: string }[];
}

/**
 * Drives one run: alternates a scheduler pass with up to `workers` claims until
 * the run reaches a terminal state, the passes run out, or a pass and its claims
 * together change nothing. Nothing sleeps here: a retry that is not due yet waits
 * for the caller's clock, and a host polls with its own interval.
 */
export async function driveRun(
  orchestrator: FillOrchestrator,
  options: { readonly runId: string; readonly workers?: number; readonly maxPasses?: number; readonly eligible?: RunControlEligibility },
): Promise<DriveOutcome> {
  const workers = options.workers ?? 1;
  const maxPasses = options.maxPasses ?? 1_000;
  let work = 0;
  let passes = 0;
  const reused: string[] = [];
  const foundNothing: string[] = [];
  const refused: { code: string; reason: string }[] = [];
  let run = await readRun(orchestrator.database, options.runId);
  if (run === null) raise(`no run ${options.runId} is recorded`);
  while (passes < maxPasses) {
    passes += 1;
    // One span per pass of the scheduler: what the pass held, what it admitted and swept, and what its claims cost.
    const pass = await withSpan('scheduler.pass', { 'madarch.pass': passes }, async (span) => {
      const held = await schedulerPass(orchestrator, options);
      span.setAttribute('madarch.units', held.units);
      span.setAttribute('madarch.admitted', held.admitted);
      span.setAttribute('madarch.swept', held.swept);
      span.setAttribute('madarch.state', held.run.state);
      for (const [phase, value] of Object.entries(held.phases)) span.setAttribute(`madarch.phase.${phase}`, Math.round(value));
      return held;
    });
    run = pass.run;
    reused.push(...pass.reused);
    foundNothing.push(...pass.foundNothing);
    // The re-planning's run-level refusals ride out to the caller (madarch-tzte.26.3):
    // a pass records them, the loop collects them, and a run they stopped is the
    // caller's to hear about, not a `planning` state nothing names.
    for (const refusal of pass.refused) {
      if (refusal.unitId === '' && !refused.some((held) => held.code === refusal.code && held.reason === refusal.reason)) refused.push({ code: refusal.code, reason: refusal.reason });
    }
    if (pass.settlement.refusal?.code === 'fill-orchestrator/claim-lapsed') return { run, passes, work, settled: false, stoppedBecause: pass.settlement.refusal.reason, reused, foundNothing, refused };
    if (run.state === 'paused' || isFinalRunState(run.state)) return { run, passes, work, settled: true, reused, foundNothing, refused };
    const workStarted = performance.now();
    const slots = Math.min(Math.ceil(workers), Math.max(1, pass.ready));
    // Admission has already applied dependencies and producer limits. Each worker claims
    // through the existing queue, and a failed worker cannot leave another claim in flight.
    const outcomes = await Promise.allSettled(Array.from({ length: slots }, (_, worker) =>
      workOnce(orchestrator, { worker: `worker-${worker + 1}` })));
    let claimedThisPass = 0;
    for (const outcome of outcomes) {
      if (outcome.status === 'rejected') throw outcome.reason;
      if (outcome.value.claimed) claimedThisPass += 1;
    }
    work += claimedThisPass;
    const workMs = performance.now() - workStarted;
    annotateSpan({ 'madarch.claimed': claimedThisPass, 'madarch.workMs': Math.round(workMs) });
    if (claimedThisPass === 0 && !pass.moved) {
      // A pass that moved nothing while the run still owes work is a run held by a state its own claims cannot
      // reach: name the counts the loop waited on, so the 5 s wait that follows is not a silence.
      await emit(orchestrator, { runId: run.runId, at: orchestrator.clock(), stage: '', unitId: '', generation: null, kind: 'run-waiting', summary: JSON.stringify({ pass: passes, units: pass.units, admitted: pass.admitted, swept: pass.swept, stale: pass.stale, settlement: pass.settlement.outcome, evidence: pass.settlement.evidence }) });
      return { run, passes, work, settled: false, stoppedBecause: 'a pass and its claims together changed nothing', reused, foundNothing, refused };
    }
  }
  return { run, passes, work, settled: false, stoppedBecause: `the run did not finish within ${maxPasses} passes`, reused, foundNothing, refused };
}

/** One run's own status, for a host that reports it: the state, the counts and the events so far. */
export interface RunStatus {
  readonly run: RunRecord;
  readonly evidence: RunEvidence;
  readonly units: readonly {
    readonly unitId: string;
    readonly stageId: string;
    readonly state: UnitState;
    readonly generation: number;
    readonly attempts: number;
    /** The moment a unit standing `retry_wait` is runnable again, in the run's own milliseconds; null for any other state. */
    readonly retryAt: number | null;
  }[];
  readonly chain: ChainRecord | null;
}

/** Answers one run's status without changing anything. */
export async function runStatus(orchestrator: FillOrchestrator, runId: string): Promise<RunStatus | null> {
  const snapshot = await readRunStatusSnapshot(orchestrator.database, runId, orchestrator.product);
  if (snapshot === null) return null;
  const evidence = await runEvidence(orchestrator, runId, async () => snapshot);
  return {
    run: snapshot.run,
    evidence,
    units: snapshot.units.map((unit) => ({ unitId: unit.unitId, stageId: unit.stageId, state: unit.state, generation: unit.generation, attempts: unit.context.attempt, retryAt: unit.state === 'retry_wait' ? unit.context.retryAt : null })),
    chain: snapshot.chain,
  };
}

/** The orchestrator's own tables, so a host can create them beside the state machines'. */
;
