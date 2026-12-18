/**
 * The orchestrator a host owns (decision 0027): one service per process that
 * opens the process's one database when a fill is first asked for, creates the
 * fill's tables in it, declares the units' queue, builds the orchestrator over
 * the wiring of the product being filled and drives a run to its end.
 *
 * The one graph (decision 0034) is the fill's only graph. A unit's publication
 * lands what the stage wrote; this step's two record passes publish directly
 * through `src/graph/records.ts` and hand the orchestrator an empty draft set, so
 * the fact application below applies nothing and keeps no second store. pg-boss
 * alone hands out work; the orchestrator keeps generation and fence authority and
 * never dispatches a unit itself.
 */
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { createDatabaseOwner, type DatabaseOwner } from '../adapters/database-owner.js';
import type { OuterTransaction } from '../history-types.js';
import { byCodePoint } from '../model/order.js';
import { errorText } from '../model/error-text.js';
import { withSpan } from '../obs/trace.js';
import { readProductLocation } from '../product/manifest.js';
import { FILL_UNIT_QUEUE, unitJobAttemptSeconds } from './queue-limits.js';
import { createPgBossQueue } from '../adapters/pg-boss-queue.js';
import { consumeFillControl } from '../product/fill-runtime.js';
import { fillRunHeldElsewhere } from './run-jobs.js';
import type { FillStageConfigurationRead } from '../product/manifest/fill-config.js';
import type { SqlExecutor } from '../sql-driver.js';
import {
  DEFAULT_ORCHESTRATOR_LIMITS,
  cancelRun,
  createOrchestrator,
  driveRun,
  failAndSettleRun,
  stopHeartbeat,
  beginRunHeartbeat,
  type RunClaim,
  pauseRun,
  planRun,
  resumeRun,
  runStatus,
  startRun,
  type FillOrchestrator,
  type HumanEditGuard,
  type OrchestratorLimits,
  type ProgressSink,
  type RunControlReader,
  type RunControlEligibility,
  runControlClaimLapsed,
  type RunStatus,
  type UnitGraphReader,
  type UnitRef,
} from './orchestrator.js';
import { createOrchestratorSchema, peekRunControl, readProgress, type RunSnapshot } from '../graph/fill-orchestration.js';
import type { QueueService } from './queue.js';
import { readChain, readLatestRun, readRun, readRunUnits, type FillStateSnapshotDatabase } from '../graph/fill-state.js';
import type { StageRegistry } from './registry.js';
import type { UnitState } from './fsm.js';
import type { SnapshotSource } from '../plugin/repository-snapshot.js';

/** One product a fill runs for. */
export interface FillProduct {
  readonly name: string;
  readonly folder: string;
}

/** How one product's fill reads and writes. Every field is the caller's; nothing here guesses. */
export interface ProductFillWiring {
  /** Largest explicit plugin time bound in the pinned catalog; absent when none is declared. */
  readonly pluginMaxMinutes?: number;
  readonly graphContract: import('../graph/contract.js').GraphContract;
  readonly operations:import('./orchestrator.js').UnitOperations;
  snapshot(): Promise<RunSnapshot> | RunSnapshot;
  configuration(): Promise<FillStageConfigurationRead | undefined> | FillStageConfigurationRead | undefined;
  graph(ref: UnitRef, transaction?: SqlExecutor): Promise<UnitGraphReader> | UnitGraphReader;
  source?(): Promise<SnapshotSource> | SnapshotSource;
  inputs(ref: UnitRef): Promise<Readonly<Record<string, string | Uint8Array>>> | Readonly<Record<string, string | Uint8Array>>;
  guard?: HumanEditGuard;
  /**
   * Where a unit's graph drafts go when its generation publishes (decision 0035, item 6): a stage's vertices and
   * claims are applied inside the publication's own transaction, so a unit publishes with its claims or not at all.
   * A wiring that leaves it out publishes no graph row.
   */
}

interface ProductFill {
  readonly registry: StageRegistry;
  readonly wiring: ProductFillWiring;
}

export interface FillRunRequest {
  readonly claim?: RunClaim;
  readonly product: FillProduct;
  readonly runId: string;
  /** Whether this attempt continues a paused run instead of starting one (owner's decision, 2026-11-30). */
  readonly resume?: boolean;
  /** What the resume adds to the run's own pause bound, and the spend the store observes now. */
  readonly resumeBudget?: {
    readonly addTokens: number;
    readonly revision?: number;
    readonly observe: () => Promise<{ readonly tokens: number; readonly reported: boolean }>;
  };
  readonly workers?: number;
  readonly maxPasses?: number;
  /**
   * The bounds this run is pressed with, beside the service's own (madarch-huq3.2): the units it may plan and the attempts one
   * generation gets. The service builds the run's orchestrator over one `OrchestratorLimits`, never over a second set.
   */
  readonly limits?: Partial<OrchestratorLimits>;
}

export interface FillRunResult {
  readonly ok: true;
  readonly runId: string;
  readonly state: string;
  readonly settled: boolean;
  readonly passes: number;
  readonly work: number;
  readonly stoppedBecause?: string;
  readonly units: readonly { readonly unitId: string; readonly stageId: string; readonly state: string; readonly generation: number; readonly attempts: number }[];
  readonly reused: readonly string[];
  readonly retryWaitMs: number;
  readonly foundNothing: readonly string[];
  /** The graph kinds the run's contract declared; absent when the run held no manifest (the whole git contract). */
  readonly declaredKinds?: readonly string[];
}

export interface FillProgressAnswer {
  readonly run: { readonly id: string; readonly status: string; readonly createdAt: string; readonly updatedAt: string; readonly product: string };
  readonly units: readonly { readonly unitId: string; readonly stage: string; readonly status: string; readonly generation: number; readonly attempts: number }[];
  readonly events: readonly { readonly seq: number; readonly at: string; readonly stage: string; readonly unitId: string; readonly type: string; readonly summary: string }[];
}

export interface FillActivity {
  readonly state: 'idle' | 'active' | 'quiescent';
  readonly activeRunId: string | null;
  readonly activeRunState: string | null;
}

export type FillRunControl = 'pause' | 'stop';

export type FillRunControlAnswer =
  | { readonly ok: true; readonly runId: string; readonly state: string }
  | { readonly ok: false; readonly code: string; readonly reason: string };

export interface RefusedFillRun {
  readonly ok: false;
  readonly code: string;
  readonly reason: string;
}

export interface FillOrchestratorService {
  run(request: FillRunRequest): Promise<FillRunResult | RefusedFillRun>;
  status(request: { readonly product: FillProduct; readonly runId: string }): Promise<RunStatus | null>;
  progress(folder: string): Promise<FillProgressAnswer | null>;
  activity(request: { readonly product: FillProduct }): Promise<FillActivity>;
  control(request: { readonly productFolder: string; readonly runId: string; readonly action: FillRunControl; readonly product?: string; readonly eligible?: RunControlEligibility }): Promise<FillRunControlAnswer | null>;
  stop(): Promise<void>;
}

export interface FillOrchestratorServiceOptions {
  readonly registry: StageRegistry;
  readonly wiring?: (product: FillProduct, context: { readonly owner: DatabaseOwner }) => Promise<ProductFillWiring | ProductFill> | ProductFillWiring | ProductFill;
  readonly owner?: DatabaseOwner;
  readonly databasePath?: string;
  readonly queueName?: string;
  readonly clock?: () => number;
  readonly limits?: Partial<OrchestratorLimits>;
  readonly sink?: ProgressSink;
  readonly log?: (line: string) => void;
  readonly workers?: number;
  readonly maxPasses?: number;
  readonly queueFactory?: (owner: DatabaseOwner) => Promise<QueueService>;
  readonly control?: (product: FillProduct) => RunControlReader;
}

/** The unit states a run is finished with: nothing waits on them any longer. */
const TERMINAL_UNIT_STATES: readonly (UnitState | 'superseded')[] = ['published', 'superseded', 'failed', 'cancelled', 'stale', 'skipped'];

/** The elapsed-time budget for waiting for a run's queue work. */
const RETRY_WAIT_BUDGET_MS = 60_000;

/** Polling interval after a pass whose queue can still move work. */
const RETRY_POLL_MS = 50;

/** At most three short waits for a ready job before a worker claims more work. */
const READY_RECHECK_LIMIT = 3;

/** Applies an empty draft set: this step's stages publish through the record store, not a fact store. */

/**
 * Drives a planned run to its end, waiting for work its queue can still hand out or settle:
 * the host's own step, so a test drives a run the way a host does.
 */
export async function driveFor(orchestrator: FillOrchestrator, request: { readonly runId: string; readonly workers?: number; readonly maxPasses?: number; readonly eligible?: RunControlEligibility }): Promise<Awaited<ReturnType<typeof driveRun>> & { readonly retryWaitMs: number }> {
  let driven = await driveRun(orchestrator, request);
  const startedWaiting = performance.now();
  let waited = 0;
  let readyRechecks = 0;
  const liveUnits = async () => {
    const status = await runStatus(orchestrator, request.runId);
    return status === null ? [] : status.units.filter((unit) => !TERMINAL_UNIT_STATES.some((state) => state === unit.state));
  };
  while (!driven.settled && driven.stoppedBecause === 'a pass and its claims together changed nothing' && performance.now() - startedWaiting < RETRY_WAIT_BUDGET_MS) {
    const live = await liveUnits();
    if (live.length === 0) break;
    const due = live.flatMap((unit) => (unit.retryAt === null ? [] : [unit.retryAt]));
    // A ready job can briefly be ahead of the database clock or held by a worker that never started the unit.
    // A running unit can move once queue maintenance releases an abandoned attempt (madarch-vmx9).
    const recheckReady = readyRechecks < READY_RECHECK_LIMIT && live.some((unit) => unit.state === 'ready');
    if (!recheckReady && due.length === 0 && !live.some((unit) => unit.state === 'running')) break;
    if (recheckReady) readyRechecks += 1;
    const now = orchestrator.clock();
    const pause = recheckReady
      ? RETRY_POLL_MS
      : due.length === 0
        ? Math.max(RETRY_POLL_MS, orchestrator.limits.retryDelayMs)
        : Math.min(orchestrator.limits.retryDelayMs, Math.max(RETRY_POLL_MS, Math.min(...due) - now));
    const before = performance.now();
    await new Promise<void>((resolve) => setTimeout(resolve, pause));
    waited += performance.now() - before;
    const again = await driveRun(orchestrator, request);
    if (again.work > 0) readyRechecks = 0;
    driven = { ...again, passes: driven.passes + again.passes, work: driven.work + again.work, reused: [...driven.reused, ...again.reused], foundNothing: [...driven.foundNothing, ...again.foundNothing], refused: [...driven.refused, ...again.refused] };
  }
  // A run that stopped without settling names what still holds it — the units and the states they stand in —
  // so its report says why instead of leaving the reader with a driver that gave up (madarch-vmx9).
  const standing = driven.settled ? [] : await liveUnits();
  const named = standing.length === 0 ? {} : { stoppedBecause: `${driven.stoppedBecause ?? 'the run stopped without settling'}: ${standing.map((unit) => `${unit.unitId} stands ${unit.state}`).sort(byCodePoint).join(', ')}` };
  return { ...driven, ...named, retryWaitMs: Math.round(waited) };
}

export async function openFillDatabase(store: string): Promise<DatabaseOwner> {
  return await createDatabaseOwner({ store, connectOnly: true });
}

export async function fillProgressOf(database: FillStateSnapshotDatabase, product: string): Promise<FillProgressAnswer | null> {
  const latest = await readLatestRun(database, product);
  if (latest === null) return null;
  const units = await readRunUnits(database, latest.runId);
  const events = await readProgress(database, latest.runId);
  return {
    run: { id: latest.runId, status: latest.state, createdAt: new Date(latest.createdAt).toISOString(), updatedAt: new Date(latest.updatedAt).toISOString(), product },
    units: units.map((unit) => ({ unitId: unit.unitId, stage: unit.stageId, status: unit.state, generation: unit.generation, attempts: unit.context.attempt })),
    events: events.map((event) => ({ seq: event.seq, at: new Date(event.at).toISOString(), stage: event.stage, unitId: event.unitId, type: event.kind, summary: event.summary })),
  };
}

export function createFillOrchestratorService(options: FillOrchestratorServiceOptions): FillOrchestratorService {
  const databasePath = options.databasePath;
  const queueName = options.queueName ?? FILL_UNIT_QUEUE;
  const limits = { ...DEFAULT_ORCHESTRATOR_LIMITS, ...options.limits };
  let opening: Promise<{ owner: DatabaseOwner; queue: QueueService; opened: boolean }> | undefined;
  let stopped = false;

  async function open(): Promise<{ owner: DatabaseOwner; queue: QueueService; opened: boolean }> {
    if (opening !== undefined) return await opening;
    opening = (async () => {
      const lent = options.owner;
      if (lent === undefined) {
        if (databasePath === undefined) throw new Error("fill-orchestrator: this service was given no store: name the product's owner or its database path (src/fill/orchestrator-host.ts)");
        await withSpan('fs.mkdir', { 'file.path': dirname(databasePath) }, async () => await mkdir(dirname(databasePath), { recursive: true }));
      }
      const database = lent ?? await createDatabaseOwner({ store: databasePath!, connectOnly: true });

      await createOrchestratorSchema(database);
      const queue = await withSpan('fill.queue', { 'madarch.queue': queueName }, async () => {
        const opened = options.queueFactory !== undefined ? await options.queueFactory(database) : await createPgBossQueue({ owner: database });
        return opened;
      });
      return { owner: database, queue, opened: lent === undefined };
    })();
    return await opening;
  }

  async function wiringOf(product: FillProduct): Promise<ProductFill | RefusedFillRun> {
    if (stopped) return { ok: false, code: 'fill-orchestrator/stopped', reason: 'fill-orchestrator: this service was stopped and opens nothing further' };
    if (options.wiring === undefined) return { ok: false, code: 'fill-orchestrator/no-wiring', reason: `fill-orchestrator: nothing wires the fill of "${product.name}": give the service a wiring that reads the product's pinned snapshot, its configuration, the graph its units read, and the inputs their facts stand on` };
    const { owner } = await open();
    const wired = await options.wiring(product, { owner });
    return 'registry' in wired ? wired : { registry: options.registry, wiring: wired };
  }

  const orchestrators = new Map<string, FillOrchestrator>();
  const activeRuns = new Map<string, FillOrchestrator>();

  /**
   * The orchestrator for one product under one set of limits (madarch-huq3.2): a run pressed with bounds of its own drives over
   * an orchestrator of those bounds, and every later run of the product without them drives over the service's. The
   * limits are the orchestrator's own from its creation, so a run never moves another run's bounds.
   */
  async function orchestratorFor(product: FillProduct, override?: Partial<OrchestratorLimits>): Promise<FillOrchestrator | RefusedFillRun> {
    const key = `${product.name}\u0000${override === undefined ? '' : JSON.stringify(Object.entries(override).sort(([left], [right]) => byCodePoint(left, right)))}`;
    const held = orchestrators.get(key);
    if (held !== undefined) return held;
    const runLimits = override === undefined ? limits : { ...limits, ...override };
    const wired = await wiringOf(product);
    if ('ok' in wired) return wired;
    const { wiring, registry } = wired;
    const { owner, queue } = await open();
    const attemptSeconds = wiring.pluginMaxMinutes === undefined
      ? runLimits.attemptSeconds
      : Math.max(runLimits.attemptSeconds, unitJobAttemptSeconds(wiring.pluginMaxMinutes));
    await queue.declare({ name: queueName, leaseSeconds: attemptSeconds, heartbeatSeconds: runLimits.heartbeatSeconds, retries: 0, retryDelaySeconds: 0, retryBackoff: false, singletons: true });
    const built = createOrchestrator({
      database: { transaction: owner.transaction.bind(owner), graphContract: wiring.graphContract },
      registry,
      queue,
      queueName,
      product: product.name,
      configuration: () => wiring.configuration(),
      snapshot: () => wiring.snapshot(),
      graph: (ref, transaction) => wiring.graph(ref, transaction),
      inputs: (ref) => wiring.inputs(ref),
      operations:wiring.operations,
      ...(options.clock === undefined ? {} : { clock: options.clock }),
      ...(options.sink === undefined ? {} : { sink: options.sink }),
      control: options.control !== undefined ? options.control(product) : async (runId: string, driveHasClaim?: boolean) => {
        const saved = await peekRunControl(owner, runId);
        // A budget cut can finish the last unit in the same pass. Consume its pause before settling the run.
        if (saved === 'pause') return 'paused';
        if (!driveHasClaim && saved === 'stop') return 'stopped';
        return await consumeFillControl(product.folder, runId);
      },
      ...(wiring.guard === undefined ? {} : { guard: wiring.guard }),
      limits: runLimits,
      ...(options.log === undefined ? {} : { log: options.log }),
    });
    orchestrators.set(key, built);
    return built;
  }

  function productNameOf(folder: string): string {
    const read = readProductLocation(folder);
    if (!read.ok) throw new Error(`fill-orchestrator: the fill of ${folder} cannot name its product: ${read.message} (${read.file}, line ${read.line})`);
    return read.product.name;
  }

  async function databaseForReads(): Promise<DatabaseOwner | undefined> {
    if (stopped) return undefined;
    if (options.owner === undefined && (databasePath === undefined || existsSync(databasePath) === false)) return undefined;
    return (await open()).owner;
  }

  return {
    async activity(request: { readonly product: FillProduct }): Promise<FillActivity> {
      const database = await databaseForReads();
      if (database === undefined) return { state: 'idle', activeRunId: null, activeRunState: null };
      const chain = await readChain(database, request.product.name);
      if (chain === null) return { state: 'idle', activeRunId: null, activeRunState: null };
      const activeRunId = chain.context.activeRunId ?? null;
      const active = activeRunId === null ? null : await readRun(database, activeRunId);
      return { state: chain.state, activeRunId, activeRunState: active?.state ?? null };
    },
    async control(request: { readonly productFolder: string; readonly runId: string; readonly action: FillRunControl; readonly product?: string; readonly eligible?: RunControlEligibility }): Promise<FillRunControlAnswer | null> {
      const product: FillProduct = { name: request.product ?? productNameOf(request.productFolder), folder: request.productFolder };
      const built = activeRuns.get(request.runId) ?? await orchestratorFor(product);
      if ('ok' in built) return { ok: false, code: built.code, reason: built.reason };
      const status = await runStatus(built, request.runId);
      if (status === null) return null;
      if (request.action === 'pause' && status.run.state !== 'running') return { ok: false, code: 'fill-orchestrator/control-refused', reason: `fill-orchestrator: run "${request.runId}" stands ${status.run.state}, and only a running run takes a pause: nothing was paused` };
      try {
        const settled = request.action === 'pause' ? await pauseRun(built, request) : await cancelRun(built, { ...request, cause: 'stopped from the fill progress panel' });
        if ('lapsed' in settled && settled.lapsed) return { ok: false, code: 'fill-orchestrator/claim-lapsed', reason: settled.settlement.refusal!.reason };
        return { ok: true, runId: settled.run.runId, state: settled.run.state };
      } catch (error) {
        return { ok: false, code: runControlClaimLapsed(error) !== undefined ? 'fill-orchestrator/claim-lapsed' : 'fill-orchestrator/control-refused', reason: (error as Error).message };
      }
    },
    async progress(folder: string): Promise<FillProgressAnswer | null> {
      const database = await databaseForReads();
      if (database === undefined) return null;
      return await fillProgressOf(database, productNameOf(folder));
    },
    async run(request: FillRunRequest): Promise<FillRunResult | RefusedFillRun> {
      if (options.wiring !== undefined && options.owner === undefined && databasePath === undefined) {
        return { ok: false, code: 'fill-orchestrator/no-store', reason: `fill-orchestrator: this service was given no store for ${JSON.stringify(request.product.name)}: name the product's owner or its database path (src/fill/orchestrator-host.ts)` };
      }
      const built = await withSpan('fill.ready', { 'madarch.product': request.product.name }, async () => await orchestratorFor(request.product, request.limits));
      if ('ok' in built) return built;
      const orchestrator = built;
      activeRuns.set(request.runId, orchestrator);
      beginRunHeartbeat(orchestrator, request.runId, request.claim);
      const claim = request.claim;
      const eligible = claim === undefined ? undefined : (tx: OuterTransaction) => claim.queueService.fence(claim.job, tx);
      let needsFailureSettlement = false;
      const finishStop = async (): Promise<FillRunResult | RefusedFillRun | undefined> => {
        const run = await readRun(orchestrator.database, request.runId);
        if (run?.state !== 'cancelling' && run?.state !== 'cancelled') return undefined;
        const result = await cancelRun(orchestrator, { runId: request.runId, cause: 'the person stopped the run', ...(eligible === undefined ? {} : { eligible }) });
        needsFailureSettlement = false;
        if (result.lapsed) return { ok: false, code: 'fill-orchestrator/claim-lapsed', reason: 'the run claim lapsed while stopping' };
        const status = await runStatus(orchestrator, request.runId);
        return { ok: true, runId: request.runId, state: result.run.state, settled: result.run.state === 'cancelled', passes: 0, work: 0, retryWaitMs: 0, units: (status?.units ?? []).map(unit => ({ unitId: unit.unitId, stageId: unit.stageId, state: unit.state, generation: unit.generation, attempts: unit.attempts })), reused: [], foundNothing: [] };
      };
      const failRun = async (detail: string) => {
        needsFailureSettlement = false;
        return await failAndSettleRun(orchestrator, {
          runId: request.runId, detail, ...(eligible === undefined ? {} : { eligible }),
        });
      };
      // The claim's heartbeat lasts as long as this attempt drives the run: an attempt that returned — settled,
      // refused or given up — leaves a claim that is no longer this process's to keep alive (ALX-2024).
      try {
        if (request.resume === true) {
          const budget = request.resumeBudget;
          const observed = budget === undefined ? undefined : await budget.observe();
          await resumeRun(orchestrator, {
            runId: request.runId,
            ...(budget?.revision === undefined ? {} : { revision: budget.revision }),
            ...(budget === undefined || observed === undefined ? {} : { budget: { addTokens: budget.addTokens, observed } }),
            // The claim this process drives the run with is the same fence `startRun` checks (review ALX-2214): a lease that
            // lapsed between reading the spend and the resume's transaction adds no budget and lifts no pause.
            ...(eligible === undefined ? {} : { eligible }),
          });
        }
        const started = await withSpan('fill.start', { 'madarch.run': request.runId }, async () => await startRun(orchestrator, {
          runId: request.runId,
          ...(request.claim === undefined ? {} : { claim: request.claim }),
          // A run this process drives without a `fill-runs` job of its own — `madarch fill` and the daemon's inline press —
          // takes the chain from another run only when the product's queue holds no attempt for it: the queue's claim is
          // the proof a run that published nothing for the recovery window is still driven (ALX-2024, ALX-2026 finding 5).
          ...(request.claim === undefined
            ? { heldByQueue: async (transaction?: OuterTransaction) => await fillRunHeldElsewhere((await open()).owner, request.product.folder, transaction) }
            : {}),
        }));
        if (!started.ok) return { ok: false, code: started.code, reason: started.reason };
        needsFailureSettlement = true;
        const planned = await withSpan('fill.plan', { 'madarch.run': request.runId }, async (span) => {
          const held = await planRun(orchestrator, { runId: request.runId });
          span.setAttribute('madarch.outcome', held.outcome);
          return held;
        });
        if (planned.outcome === 'refused') {
          const stopped = await finishStop();
          if (stopped !== undefined) return stopped;
          const failed = await failRun(`${planned.code}: ${planned.reason}`);
          if (failed.run?.state === 'cancelling') return (await finishStop())!;
          return { ok: false, code: planned.code, reason: planned.reason };
        }
        const driven = await withSpan('fill.drive', { 'madarch.run': request.runId, 'madarch.workers': request.workers ?? options.workers ?? 1 }, async () => await driveFor(orchestrator, {
          runId: request.runId,
          workers: request.workers ?? options.workers ?? 1,
          ...(eligible === undefined ? {} : { eligible }),
          ...(request.maxPasses === undefined && options.maxPasses === undefined ? {} : { maxPasses: request.maxPasses ?? options.maxPasses }),
        }));
        const status = await runStatus(orchestrator, request.runId);
        const refusal = driven.refused[0];
        if (!driven.settled && refusal !== undefined) {
          if (refusal.code !== 'fill-orchestrator/claim-lapsed') {
            const stopped = await finishStop();
            if (stopped !== undefined) return stopped;
            const failed = await failRun(`${refusal.code}: ${refusal.reason}`);
            if (failed.run?.state === 'cancelling') return (await finishStop())!;
          }
          return { ok: false, code: refusal.code, reason: refusal.reason };
        }
        const reused = [...new Set([...(planned.outcome === 'planned' ? planned.reused : []), ...driven.reused])].sort(byCodePoint);
        const foundNothing = [...new Set([...(planned.outcome === 'planned' ? planned.foundNothing : []), ...driven.foundNothing])].sort(byCodePoint);
        return {
          ok: true, runId: driven.run.runId, state: driven.run.state, settled: driven.settled, passes: driven.passes, work: driven.work,
          retryWaitMs: driven.retryWaitMs,
          ...(driven.stoppedBecause === undefined ? {} : { stoppedBecause: driven.stoppedBecause }),
          units: (status?.units ?? []).map((unit) => ({ unitId: unit.unitId, stageId: unit.stageId, state: unit.state, generation: unit.generation, attempts: unit.attempts })),
          reused, foundNothing,
        };
      } catch (error) {
        if (runControlClaimLapsed(error) !== undefined) return { ok: false, code: 'fill-orchestrator/claim-lapsed', reason: String(error) };
        if (needsFailureSettlement) {
          const detail = errorText(error).trim() || 'the fill threw without an error message';
          try {
            const stopped = await finishStop();
            if (stopped !== undefined) return stopped;
            const failed = await failRun(detail);
            if (failed.run?.state === 'cancelling') return (await finishStop())!;
          } catch (cleanupError) { throw new AggregateError([error, cleanupError], detail, { cause: error }); }
        }
        throw error;
      } finally {
        if (activeRuns.get(request.runId) === orchestrator) activeRuns.delete(request.runId);
        stopHeartbeat(orchestrator);
      }
    },
    async status(request: { readonly product: FillProduct; readonly runId: string }): Promise<RunStatus | null> {
      const built = await orchestratorFor(request.product);
      if ('ok' in built) return null;
      return await runStatus(built, request.runId);
    },
    async stop(): Promise<void> {
      if (stopped) return;
      stopped = true;
      for (const orchestrator of orchestrators.values()) stopHeartbeat(orchestrator);
      orchestrators.clear();
      activeRuns.clear();
      if (opening === undefined) return;
      const opened = await opening;
      let failure: unknown;
      try { await opened.queue.stop(); } catch (error) { failure ??= error; }
      if (opened.opened) { try { await opened.owner.close(); } catch (error) { failure ??= error; } }
      if (failure !== undefined) throw failure;
    },
  };
}
