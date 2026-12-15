/**
 * The one fill (madarch-8bdc.2.5, item 6): every caller runs a fill through this
 * function — the wiki's button, `madarch fill`, the daemon, scripts and
 * tests alike.
 *
 * What a caller may choose is a parameter here: the steps of the one list
 * (`steps`, `FILL_STEP_IDS`) and the repository paths the fill covers (`paths`).
 * There is no other code path for a subset — a later "update by commit" or "the files
 * the working tree changed" is this function with other arguments.
 */
import type { FillAdmission } from './admission.js';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { closeTrace, openTrace, runInTrace, withSpan } from '../obs/trace.js';
import { rawRetentionOf } from '../knowledge/settings.js';
import { log } from '../obs/log.js';
import { here } from './fsm-core.js';
import { createFillOrchestratorService, type FillRunResult, type RefusedFillRun } from './orchestrator-host.js';
import type { FillStageConfigurationRead } from '../product/manifest/fill-config.js';
import { fillSteps } from './steps.js';
import { createRunRepositoryInputs } from '../plugin/repository-input.js';
import { failRequestedFill } from '../graph/fill-orchestration.js';
import { withAssertionContract } from '../graph/system-contract.js';
import { EMPTY_CONTRACT } from '../graph/contract.js';

import type { StageRegistry } from './registry.js';
import { createStagesFill, type StagesFillOptions, type UnreadRepository } from '../product/fill-stages.js';
import type { PluginAgentOptions } from '../plugin/agent.js';
import { AgentRunBudget, reportedNewTokens } from './agent-meter.js';
import { readRunObservedUsage } from '../adapters/agent-usage.js';

/** What one fill is asked for. */
export interface RunFillOptions {
  /** The store owner prepares the published contract and plugin installations before the fill runs. */
  readonly prepareContract?: NonNullable<Parameters<typeof createStagesFill>[0]['prepareContract']>;
  /** The product's folder: its manifest and the repositories it pins. */
  readonly product: string;
  /** The process's one database owner. */
  readonly database: StagesFillOptions['database'];
  readonly manifestPoint?: StagesFillOptions['manifestPoint'];
  /** The steps of the one list to run; the whole list when it is left out. */
  readonly steps?: readonly string[];
  /** The repository paths this fill covers, as prefixes; the whole tree when it is left out. */
  readonly paths?: readonly string[];
  readonly admission?: FillAdmission;
  readonly verifyAdmission?: boolean;
  /**
   * The kinds this fill was asked for (madarch-stm0.6, decision 0035 items 11 and 31), in the dependency order to run
   * them in, and with a vertex the one entity it rewrites. Left out, the fill takes every kind as a whole fill does.
   */
  readonly targets?: { readonly kinds: readonly string[]; readonly vertex?: string; readonly requested?: readonly string[]; readonly pluginsOnly?: boolean };
  /** The plugin closures this run trusts beside the release's: a test's fixture, or a person's approval. */
  readonly releaseHashes?: readonly string[];
  /** The supervised ACP adapter available to agent plugin turns, only for this run. */
  readonly pluginAgent?: PluginAgentOptions | null;
  /** Maximum reported tokens shared by every plugin agent in this run: the explicit smoke bound, never a normal fill's. */
  readonly tokenCap?: number;
  /** The optional soft pause: the spend after which the run pauses and keeps what it committed (owner's decision, 2026-11-30). */
  readonly pauseAfterTokens?: number;
  /**
   * A resume of a paused run, with the budget the person added (owner's decision, 2026-11-30): the same run continues under
   * a bound that stands above its observed spend, and a duplicate or stale click adds nothing. Absent, the run starts.
   */
  readonly resume?: { readonly addTokens: number; readonly revision?: number };
  /** This machine and its person chose to run plugins without isolation. */
  readonly unconfined?: boolean;
  /** The run's id; a second press of one moment is one run. */
  readonly runId?: string;
  /**
   * The run's own job, when the caller claimed one: the fill-run job whose claim is the run's lock (decision
   * 0039, item 12). `madarch fill --role fill` is handed the job it claimed; a run a person's own process
   * drives claims none, and the run's own state is the whole record of it.
   */
  readonly claim?: import('./orchestrator.js').RunClaim;
  /** The content language the press named, when it named one: recorded on the run's root span, never a statement. */
  readonly language?: string;
  /**
   * The store the run's trace is kept under (`<store>/traces/<run>.jsonl`); the home
   * folder when it is left out. A fill run always leaves its trace, whether it
   * succeeds or fails.
   */
  readonly store?: string;
  /** The environment the machine's settings are read from (`settings.json`); the process's own when left out. */
  readonly settingsEnv?: Readonly<Record<string, string | undefined>>;
  /** The home folder the host keeps its own files under; a temporary folder when it is left out. */
  readonly home?: string;
  readonly clock?: () => number;
  readonly limits?: Parameters<typeof createFillOrchestratorService>[0]['limits'];
  readonly log?: (line: string) => void;
  readonly sink?: Parameters<typeof createFillOrchestratorService>[0]['sink'];
  readonly workers?: number;
  readonly maxPasses?: number;
  /**
   * The service the run is driven by, handed over once it stands: a caller that keeps a
   * person's pause and stop (the wiki's button) needs the handle while the run lasts. The
   * runner stops the service when the run answers, whether it succeeded or not.
   */
  readonly onService?: (service: ReturnType<typeof createFillOrchestratorService>) => void;
  /**
   * Keeps the service open after the run answers, for a caller that reads the run's store
   * through it afterwards (the daemon's progress, control and unit tools). The caller stops
   * it; left out, the runner stops the service when the run answers.
   */
  readonly keepService?: boolean;
}

/** What one fill answered: the host's result, and the repositories it named as unread (a checkout with no commit). */
export type FillRunAnswer =
  | (FillRunResult & {
    /**
     * The declared repositories this run could not read, each with its path and the state it is
     * in. Absent for a run that pinned everything.
     */
    readonly unread?: readonly UnreadRepository[];
  })
  | RefusedFillRun;

/**
 * One list with the steps a caller did not name disabled: the derived graph plans only
 * the requested steps and what they declare they depend on, and never a step outside
 * the list (a stage that is out of `FILL_STEP_IDS` is not in the registry at all).
 */
function narrowed(wiring: Awaited<ReturnType<typeof createStagesFill>>['wiring'], wanted: ReadonlySet<string>, registry: StageRegistry): Awaited<ReturnType<typeof createStagesFill>>['wiring'] {
  return {
    ...wiring,
    configuration: async (): Promise<FillStageConfigurationRead | undefined> => {
      const held = await wiring.configuration();
      const stages: Record<string, unknown> = Object.create(null);
      if (held !== undefined && !held.ok) return held;
      for (const stage of registry.all()) {
        const own = held?.stages[stage.id];
        const object = own !== null && typeof own === 'object' && !Array.isArray(own) ? own as Record<string, unknown> : undefined;
        stages[stage.id] = object === undefined ? { enabled: wanted.has(stage.id) } : { ...object, enabled: wanted.has(stage.id) && object['enabled'] !== false };
      }
      return held === undefined
        ? { ok: true, file: registry.all()[0]?.id ?? '', stages, lines: {} }
        : { ...held, stages };
    },
  };
}

/**
 * Runs one fill and answers what the host answered. A refused, failed or blocked run is
 * the caller's to report: this function never turns a failure into a smaller success. A
 * fill that fails before its host begins ends the run it was asked for `failed`, with the
 * cause, and throws that failure (ALX-464).
 */
export async function runFill(options: RunFillOptions): Promise<FillRunAnswer> {
  const product = resolve(options.product);
  if (options.tokenCap !== undefined && (!Number.isInteger(options.tokenCap) || options.tokenCap < 1)) throw new Error(`${resolve(product, 'madarch/catalog.yaml')}:1: token cap must be a positive integer`);
  const maxUnits = options.limits?.maxUnits;
  if (maxUnits !== undefined && (!Number.isInteger(maxUnits) || maxUnits < 1)) throw new Error(`${resolve(product, 'madarch/catalog.yaml')}:1: max units must be a positive integer`);
  const retries = options.limits?.retries;
  if (retries !== undefined && (!Number.isInteger(retries) || retries < 0)) throw new Error(`${resolve(product, 'madarch/catalog.yaml')}:1: retries must be a whole number, 0 or more`);
  const runId = options.runId ?? `fill-${String(Date.now())}`;
  const store = options.store ?? options.home ?? join(tmpdir(), 'madarch-fill-home');
  const traced = openTrace({ store, runId, append: options.claim !== undefined, retention: rawRetentionOf(options.settingsEnv ?? process.env) });
  const steps = [...(options.steps ?? fillSteps())];
  try {
    return await runInTrace(traced, async () => await withSpan('fill.run', {
      'madarch.run': runId,
      'madarch.product': product,
      'madarch.steps': steps,
      'madarch.workers': options.workers ?? 1,
      ...(options.language === undefined ? {} : { 'madarch.language': options.language }),
      // The press's own bound, kept with the run so the spend beside it has the cap it was held to (madarch-64o5.63).
      ...(options.tokenCap === undefined ? {} : { 'madarch.tokenCap': options.tokenCap }),
    }, async () => {
      log.info('fill started', { runId, product, steps, store });
      const answer = await runFillTraced(options, runId, store);
      if (answer.ok) log.info('fill ended', { runId, state: answer.state, settled: answer.settled, units: answer.units.length, passes: answer.passes });
      else log.error('fill was refused', { runId, code: answer.code, path: product }, new Error(answer.reason));
      return answer;
    }));
  } catch (error) {
    log.error('fill failed', { file: here(), path: product, runId }, error);
    throw error;
  } finally {
    closeTrace(traced);
  }
}

/** One fill with its run id settled by `runFill`: the work the trace surrounds. */
async function runFillTraced(options: RunFillOptions, runId: string, store: string): Promise<FillRunAnswer> {
  const product = resolve(options.product);
  const wanted = new Set(options.steps ?? fillSteps());
  const held = new Set(fillSteps());
  const unknown = [...wanted].filter((step) => !held.has(step));
  if (unknown.length > 0) throw new Error(`runFill: ${unknown.map((step) => JSON.stringify(step)).join(', ')} is not a step of this fill; its steps are ${[...held].sort().join(', ')} (src/fill/run.ts)`);
  const repositoryInputs = createRunRepositoryInputs();
  try {
    let fill: Awaited<ReturnType<typeof createStagesFill>>;
    let wiring: Awaited<ReturnType<typeof createStagesFill>>['wiring'];
    try {
      // What the press asked for, recorded with the run's configuration: a resume continues the same run, never today's
      // agent or scope (review ALX-2214).
      const press = {
        ...(options.pluginAgent === undefined ? {} : { agent: options.pluginAgent === null ? null : options.pluginAgent.adapter.id }),
        ...(options.pluginAgent?.adapterRevision === undefined ? {} : { adapterRevision: options.pluginAgent.adapterRevision }),
        ...(options.pluginAgent?.reasoningUnavailable === true ? { reasoningUnavailable: true } : {}),
        ...(options.pluginAgent?.preferences?.model === undefined ? {} : { model: options.pluginAgent.preferences.model }),
        ...(options.pluginAgent?.preferences?.reasoning === undefined ? {} : { reasoning: options.pluginAgent.preferences.reasoning }),
        ...(options.language === undefined ? {} : { language: options.language }),
        ...(options.tokenCap === undefined ? {} : { tokenCap: options.tokenCap }),
      };
      const budget = options.tokenCap === undefined ? undefined : new AgentRunBudget({ tokens: options.tokenCap });
      fill = await createStagesFill({
        product, database: options.database, store, runId,
        ...(options.manifestPoint === undefined ? {} : { manifestPoint: options.manifestPoint }),
        prepareRepositoryInputs: repositoryInputs.prepare,
        ...(Object.keys(press).length === 0 ? {} : { press }),
        ...(options.pauseAfterTokens === undefined ? {} : { pauseAfterTokens: options.pauseAfterTokens }),
        ...(options.resume === undefined ? {} : { resume: true }),
        ...(budget === undefined ? {} : { budget, tokenCap: options.tokenCap }),
        ...(options.prepareContract === undefined ? {} : { prepareContract: options.prepareContract }),
        ...(options.paths === undefined ? {} : { paths: options.paths }),
        ...(options.admission === undefined ? {} : { admission: options.admission, verifyAdmission: options.verifyAdmission }),
        ...(options.targets === undefined ? {} : { targets: options.targets }),
        ...(options.releaseHashes === undefined ? {} : { releaseHashes: options.releaseHashes }),
        ...(options.pluginAgent == null ? {} : { pluginAgent: options.pluginAgent }),
        ...(options.unconfined === true ? { unconfined: true } : {}),
      });
      // The cap counts the run, never one process of it (ALX-3695): a resume, or a second attempt of the same run's job,
      // continues the run with the spend the store already recorded, so this process's budget starts from that spend rather
      // than from zero. Read after the store's schema stands, where nothing of this run has spent yet.
      if (budget !== undefined) budget.restore(reportedNewTokens((await readRunObservedUsage(options.database, runId)).rows).tokens);
      wiring = fill.registry.all().every((stage) => wanted.has(stage.id)) ? fill.wiring : narrowed(fill.wiring, wanted, fill.registry);
      // Reading the pins is what names a checkout with no commit: the answer says what the run did for
      // it once the run has settled, and a run of this product still reads every other repository.
      await fill.wiring.snapshot();
    } catch (error) {
      // A fill that never began leaves no run standing: the run a caller asked for (the api role writes it when the
      // person presses the fill) ends `failed` with this cause, where a reader would otherwise see it `running` for
      // ever (ALX-464). A run that already stands active or terminal is not touched.
      if (options.admission === undefined) await failRequestedFill({ transaction: options.database.transaction.bind(options.database), graphContract: withAssertionContract(EMPTY_CONTRACT) }, runId, error instanceof Error ? error.message : String(error)).catch(() => undefined);
      throw error;
    }
    const service = createFillOrchestratorService({
      owner: options.database as never,
      registry: fill.registry,
      wiring: () => wiring,
      ...(options.clock === undefined ? {} : { clock: options.clock }),
      ...(options.log === undefined ? {} : { log: options.log }),
      ...(options.sink === undefined ? {} : { sink: options.sink }),
      ...(options.workers === undefined ? {} : { workers: options.workers }),
      ...(options.maxPasses === undefined ? {} : { maxPasses: options.maxPasses }),
    });
    try {
      options.onService?.(service);
      const result = await service.run({
        product: fill.product, runId, ...(options.claim === undefined ? {} : { claim: options.claim }),
        // The run's own bounds (madarch-huq3.2): the press's unit limit and attempts, applied to this run alone over the one
        // `OrchestratorLimits` the host builds its orchestrator from.
        ...(options.limits === undefined ? {} : { limits: options.limits }),
        // The resume is the run's own state machine's step, taken by the process that drives it: the store's observed
        // spend is read here, where the store's owner stands, and the host applies the bound under the run's own fence.
        ...(options.resume === undefined ? {} : {
          resume: true,
          resumeBudget: {
            addTokens: options.resume.addTokens,
            ...(options.resume.revision === undefined ? {} : { revision: options.resume.revision }),
            observe: async () => reportedNewTokens((await readRunObservedUsage(options.database, runId)).rows),
          },
        }),
      });
      const unread = fill.unread();
      // The kinds this run's contract declared, so the store's finish reads only the tables the manifest made.
      const kinds = fill.kinds;
      const declaredKinds = kinds === undefined ? undefined : kinds === false ? [] : [...kinds.vertex, ...kinds.edge];
      const withKind = declaredKinds === undefined ? result : { ...result, declaredKinds };
      if (unread.length === 0) return withKind;
      return withKind.ok ? { ...withKind, unread: [...unread] } : withKind;
    } finally {
      if (options.keepService !== true) await service.stop();
    }
  } finally {
    await repositoryInputs.close();
  }
}
