import { addressedCheckProducer } from '../model/fill-addressed-check.js';
/**
 * Product wiring for ordinary declared plugin execution. The host pins repository
 * bytes and configuration once per run; plugins interpret those bytes and publish
 * their declared graph outputs through the same generic publication path.
 */
import { applicabilitySnapshotOf, storedApplicability } from '../graph/applicability.js';
import { writeContractOf } from '../graph/graph-writes.js';
import { fillStepDependencyOrder, validateFillStepPlan } from '../knowledge/fill-steps.js';
import { prepareFillAdmission } from '../knowledge/fill-plan.js';
import { admittedDeclarations, FillPlanChanged, type FillAdmission } from '../fill/admission.js';
import { existsSync, readFileSync } from 'node:fs';
import { sanitizeRepositoryUrl } from '../plugin/repository-input.js';
import { resolve } from 'node:path';
import { byCodePoint } from '../model/order.js';
import { withSpan, withSpanSync } from '../obs/trace.js';
import { isRepositoryPath } from '../fill/facts.js';
import type { FillStageConfigurationRead } from './manifest/fill-config.js';
import { assertPluginTurnsEnabled } from './manifest/fill-config.js';
import { createOneGraphSchema } from '../graph/one-graph.js';
import { withAssertionContract } from '../graph/system-contract.js';
import { createOperationHost,replayDeferredOperation,resolveOperationScope,setProductOperationRunState } from '../graph/operation-host.js';
import { EMPTY_CONTRACT, type GraphContract } from '../graph/contract.js';
import { homeKind, type KindDecl, type KindsManifest } from './manifest/kinds.js';
import { resolveFileText } from '../knowledge/file-text-kind.js';
import { newUid } from '../graph/uid.js';
import { graphContractOf } from '../fill/stages/plugin-contract.js';
import { planManifestFill } from '../plugin/fill-declarations.js';
import type { PluginAgentOptions } from '../plugin/agent.js';
import type { PluginLockEntry } from '../plugin/lock.js';
import type { FillProduct, ProductFillWiring } from '../fill/orchestrator-host.js';
import { predictUnitReuse, unitIdFor, type UnitRef } from '../fill/orchestrator.js';
import { canonicalJson } from '../model/canonical.js';
import { FILL_PROMPT_REVISION } from '../fill/agent-summary.js';
import { FILL_ANSWER_SCHEMA_REVISION } from '../model/agent-submission.js';
import type { FillForecast, FillStep } from '../model/fill-step-view.js';
import {readConfirmedRoots,readOpenDeferred,readRunConfiguration,readRunPauseSetting,readSplitParents,snapshotTransaction} from '../graph/fill-orchestration.js';
import type { RunSnapshot } from '../graph/fill-orchestration.js';
import type { StageRegistry } from '../fill/registry.js';
import { codeRepositoryPins, createGitSnapshotSource, type RepositoryPin, type SnapshotSource } from '../plugin/repository-snapshot.js';
import { createStageRegistry } from '../fill/stages/index.js';
import { runGitOutput, sameFolder } from './git.js';
import { hashFillInput } from './fill-runtime.js';
import { answerPluginGraphQuery, pluginGraphAnswerer, createPluginGraphCache,pluginTurnAuthority,FINALIZE_RETIREMENTS_UNIT,finalizeRetirementsScheduling,pluginTurnStepPlan,PLUGIN_TURN_STAGE_ID } from '../fill/plugin-turns.js';
import type { OuterTransaction } from '../history-types.js';
import { readRunObservedUsage } from '../adapters/agent-usage.js';
import { RunBudgetPause } from '../fill/run-budget-pause.js';
import type { AgentRunBudget } from '../fill/agent-meter.js';
import type { ProductIdentity } from './manifest.js';
import { fillFolderIdentity, productRepositoryId } from './identity.js';
import { headCommitOf } from './fill-updates.js';
import { raise } from '../model/raise.js';
import { readPublishedManifest, startupBinding, type PublishedManifestPoint } from '../graph/manifest-publication.js';
import { withManifestContract } from '../graph/manifest-contract.js';
import { engineFirstFillStages, type FirstFillRead } from './manifest/workflows.js';

/**
 * The process's one connection as this wiring names it: the type the graph store
 * is built over. Naming the store's own parameter type keeps this module from
 * importing the connection (decision 0033, item 3: only the graph store and the
 * storage layer import it) while still reading and lending the owner the host
 * created.
 */
type FillDatabase = Parameters<typeof createOneGraphSchema>[0];

/** What one product's stages fill is built from. */
export interface StagesFillOptions {
  /** Run-owned repository preparation; each PluginHost still snapshots its own input bytes. */
  readonly prepareRepositoryInputs?: typeof import('../plugin/repository-input.js').prepareRepositoryInputs;
  /** The store owner prepares the published contract and plugin installations before the fill runs. */
  readonly prepareContract?: (contract: GraphContract, installedPlugins: readonly Pick<PluginLockEntry, 'id' | 'version'>[]) => Promise<void>;
  /** The product's folder: its manifest, the product repository, and its `repos/`. */
  readonly product: string;
  /**
   * The database the run's facts, its units, its reads and its queue live in —
   * the process's one owner (decision 0027). This module reads and writes it
   * through the host; it neither opens nor closes it.
   */
  readonly database: FillDatabase;
  readonly manifestPoint?: PublishedManifestPoint;
  /** Repository path prefixes forwarded to ordinary plugin inputs. */
  readonly paths?: readonly string[];
  readonly admission?: FillAdmission;
  readonly verifyAdmission?: boolean;
  /**
   * The kinds this run was asked for (madarch-stm0.6, decision 0035 items 11 and 31): their plugin turns only, in this
   * dependency order, and with a vertex the one entity it rewrites. Left out, the run fills every kind the manifest binds
   * a plugin to, as a whole fill does.
   */
  readonly targets?: { readonly kinds: readonly string[]; readonly vertex?: string; readonly requested?: readonly string[]; readonly pluginsOnly?: boolean };
  /** The plugin closures this fill trusts beside the release's. */
  readonly releaseHashes?: readonly string[];
  /** The supervised ACP adapter available to this run's agent plugin turns. */
  readonly pluginAgent?: PluginAgentOptions;
  /**
   * The run's id, which a run's trace and its metered agent spend are named by (madarch-stm0.4). Left out, the run has
   * no id yet and no spend of its own to record: a caller that drives the stages without `runFill` names none.
   */
  readonly runId?: string;
  /** The budget explicitly supplied for this run, never a saved catalogue selection. */
  readonly budget?: AgentRunBudget;
  /**
   * The store the run's trace is kept under, whose `traces` folder also holds each agent unit's exchange
   * (madarch-64o5.88). Left out, the agent still runs and madarch keeps no exchange of its own.
   */
  readonly store?: string;
  /** The explicit hard token bound a smoke run takes; a normal fill takes none (owner's decision, 2026-11-30). */
  readonly tokenCap?: number;
  /**
   * The optional soft pause of this run (owner's decision, 2026-11-30): the spend after which the run pauses and keeps
   * what it committed. Read from the run's own record by the caller that started it, so a resumed run keeps its bound.
   */
  readonly pauseAfterTokens?: number;
  /**
   * Whether this process continues a paused run (owner's decision, 2026-11-30): a resumed run's bound is written by the
   * resume itself, after this wiring is built, so the gate stands from the start and reads the record's threshold at each
   * checkpoint. Without it a run paused by hand at a bound of its own, then given a budget, would never pause again
   * until its process restarted (review ALX-2214).
   */
  readonly resume?: boolean;
  /**
   * What the press asked this run for (review ALX-2214): its agent, model, reasoning, language and explicit cap, recorded
   * with the run's configuration so a resume continues the same run rather than today's settings.
   */
  readonly press?: RunSnapshot['press'];
  /** This machine and its person chose to run plugins without isolation. */
  readonly unconfined?: boolean;
}

/** One product's stages fill: the registry the run derives its stage graph from, and the wiring the host drives it with. */
export interface StagesFill {
  /** The product as the host names it. */
  readonly product: FillProduct;
  /** The ordinary plugin stage, registered over this product's own declarations. */
  readonly registry: StageRegistry;
  readonly wiring: ProductFillWiring;
  /** The graph kinds the product's contract declared (false when it declares none). */
  readonly kinds: false | { readonly vertex: readonly string[]; readonly edge: readonly string[] } | undefined;
  /**
   * The declared repositories this run could not pin, each with its path and the state it is
   * in: a checkout that holds no commit yet. A run reads the repositories it can and says what
   * it did for these, rather than refusing the product.
   */
  readonly unread: () => readonly UnreadRepository[];
  readonly previewSteps: (steps: readonly FillStep[]) => Promise<FillStep[]>;
}

/**
 * The digest of the stages a registry declares: their ids and versions, one
 * `<id>@<version>` line each, in code point order. It is what a run's
 * `registryHash` names (`RunSnapshot`) and one of the inputs every unit's facts
 * stand on, so a stage whose version moved replaces what it published.
 */
function declaredStagesDigest(registry: StageRegistry): string {
  return hashFillInput(registry.all().map((stage) => `${stage.id}@${String(stage.version)}`).join('\n'));
}

/** Builds a run from the published declarations and its own repository pins. */
export async function createStagesFill(options: StagesFillOptions): Promise<StagesFill> {
  return await wireStagesFill(options);
}

/** Repository identity and pins read once for both forecast memoization keys and reuse prediction. */
export interface FillPreviewInputs {
  readonly identityRead: ReturnType<typeof fillFolderIdentity>;
  readonly pinnedRead: PinnedRepositories;
  readonly pinsKey: string;
}

/** Reads the exact repository inputs (HEAD, origin URL, shallow history boundary) that reuse prediction depends on. */
export function readFillPreviewInputs(folder: string, manifest: KindsManifest, admission: FillAdmission): FillPreviewInputs {
  const resolved = resolve(folder);
  const identityRead = withSpanSync('fill.identity', { 'madarch.product': resolved }, () => fillFolderIdentity(resolved, manifest.productIdentity));
  const pinnedRead = pinsOf(identityRead.identity, identityRead.product);
  const ownId = productRepositoryId(identityRead.identity);
  const effectivePins = pinnedRead.pins.map(pin => pin.id === ownId && admission.commit !== undefined ? { ...pin, commit: admission.commit } : pin);
  return { identityRead, pinnedRead, pinsKey: pinsDigest(effectivePins) };
}

/** Previews declared roots through the same cache inputs and graph reader, without preparing a store for writes. */
export async function previewStagesFill(
  product: string, database: FillDatabase, admission: FillAdmission, steps: readonly FillStep[], adapterRevision?: string,
  manifest?: KindsManifest, previewInputs?: FillPreviewInputs,
): Promise<FillStep[]> {
  const fill = await wireStagesFill(
    { product, database, admission, targets: admission.targets },
    { adapterRevision, ...(manifest === undefined ? {} : { manifest }), ...(previewInputs === undefined ? {} : { inputs: previewInputs }) },
  );
  return await fill.previewSteps(steps);
}

async function wireStagesFill(
  options: StagesFillOptions,
  preview?: { readonly adapterRevision?: string; readonly manifest?: KindsManifest; readonly inputs?: FillPreviewInputs },
): Promise<StagesFill> {
  const folder = resolve(options.product);
  const admission = options.admission;
  const verifyAdmission = admission !== undefined && options.verifyAdmission !== false && preview === undefined;
  const resumed = (options.resume === true || (admission !== undefined && !verifyAdmission)) && options.runId !== undefined
    ? await readRunConfiguration(options.database, options.runId)
    : null;
  const manifest = preview?.manifest ?? await readPublishedManifest(options.database, options.manifestPoint ?? admission?.manifestPoint);
  const read = preview?.inputs?.identityRead ?? await withSpan('fill.identity', { 'madarch.product': folder }, async () => fillFolderIdentity(folder, manifest?.productIdentity));
  const identity = read.identity;
  const product: FillProduct = { name: identity.name, folder };
  // The pins one run stands on: read when the run plans (`snapshot`, which the
  // orchestrator asks for before it asks any stage to plan), and read by every
  // other answer of this wiring, so a run's units, its inputs and its sources
  // name one commit of each repository.
  let pinned: readonly RepositoryPin[] | undefined;
  let unread: readonly UnreadRepository[] = [];
  const ownId = productRepositoryId(identity);
  let ownPin: RepositoryPin | undefined;
  const readPins = (): readonly RepositoryPin[] => {
    const pinnedRead = preview?.inputs?.pinnedRead ?? pinsOf(identity, read.product);
    unread = pinnedRead.unread;
    return (pinned = pinnedRead.pins.map(pin => {
      if (pin.id !== ownId) return pin;
      const commit = resumed?.snapshot.commit ?? admission?.commit;
      return ownPin ??= commit === undefined ? pin : { ...pin, commit };
    }));
  };
  const pins = (): readonly RepositoryPin[] => pinned ?? readPins();
  const snapshots = createGitSnapshotSource(pins);
  const pinnedCodeRepositories = () => codeRepositoryPins(pins()).map(pin => pin.id);
  const pluginGraphCache = createPluginGraphCache();
  const pathSelection = options.paths === undefined ? undefined : JSON.stringify([...new Set(options.paths)].sort(byCodePoint));
  const workflow = manifest?.fill?.firstFill ?? engineFirstFillStages();
  const stageConfiguration: FillStageConfigurationRead = manifest?.fill?.stages
    ?? { ok: true, file: resolve(folder, 'workspace.yaml'), stages: {}, lines: {} };
  if (manifest !== undefined) {
    const plan = planManifestFill(manifest, folder, options.targets?.kinds, true, options.targets?.requested, options.targets?.pluginsOnly === true);
    assertPluginTurnsEnabled(plan.order, workflow, stageConfiguration);
  }
  const installedPlugins = manifest?.pluginLocks ?? [];
  const locks = new Map(installedPlugins.map(entry => [entry.id, entry] as const));
  if (verifyAdmission) {
    try {
      const published = await readPublishedManifest(options.database);
      if (published === undefined) throw new Error('The graph holds no published catalogue.');
      const publishedLocks = new Set(published.pluginLocks?.map(entry => entry.id));
      const missing = admission.declaration.order.find(id => !publishedLocks.has(id));
      if (missing !== undefined) throw new Error(`${folder}/madarch/plugins.lock:1: selected producer ${missing} has no enabled lock.`);
      const marks = await storedApplicability(options.database, writeContractOf(published), applicabilitySnapshotOf(published));
      const { mode, requested, vertex, pluginsOnly } = admission.targets;
      const current = prepareFillAdmission({ folder, manifest: published, selected: mode === 'kinds' ? requested : undefined,
        vertex, pluginsOnly, marks, executor: admission.executor, reasoningUnavailable: admission.reasoningUnavailable, settings: admission.settings });
      if (current.admission.planDigest !== admission.planDigest) throw new Error('The published catalogue, producer configuration or applicability of a selected kind changed.');
    } catch (error) {
      throw new FillPlanChanged(error instanceof Error ? error.message : String(error));
    }
  }
  // The plugins whose turn drives an agent: their units stand on every pin the run reads, because an agent turn may read
  // the product's own files as its roots, where a deterministic plugin enumerates the linked repositories (madarch-aljjs).
  const agentPlugins = new Set([...(manifest !== undefined ? manifest.plugins?.values() ?? [] : [])].filter((plugin) => plugin.declaration?.agent !== undefined).map((plugin) => plugin.id));
  const language = admission?.settings.language ?? options.press?.language ?? manifest?.language ?? 'en';
  const agent = options.pluginAgent;
  const recordedExecutor = resumed?.snapshot.press;
  if (recordedExecutor?.adapterRevision !== undefined && recordedExecutor.adapterRevision !== agent?.adapterRevision) {
    throw new FillPlanChanged(`${folder}/madarch/catalog.yaml:1: the installed agent adapter changed since this run was planned.`);
  }
  const executor = preview === undefined ? {
    agent: recordedExecutor?.agent ?? agent?.adapter.id, model: recordedExecutor?.model ?? agent?.preferences?.model,
    reasoning: recordedExecutor?.reasoning
      ?? (recordedExecutor?.reasoningUnavailable === true
        ? null
        : agent?.preferences?.reasoning ?? (agent?.reasoningUnavailable === true ? null : undefined)),
    adapterRevision: recordedExecutor?.adapterRevision ?? agent?.adapterRevision,
  } : {
    agent: admission?.executor.agent, model: admission?.executor.model,
    reasoning: admission?.executor.reasoning ?? (admission?.reasoningUnavailable === true ? null : undefined),
    adapterRevision: preview.adapterRevision,
  };
  const unitInputs = { locks, agents: agentPlugins, executor, language };
  // Each plugin declares its own bounds; a caller may supply a budget for this run.
  const budget = options.budget;
  const declaredBounds = [...(manifest !== undefined ? manifest.plugins?.values() ?? [] : [])].filter((plugin) => plugin.bounds !== undefined).sort((left, right) => byCodePoint(left.id, right.id));
  if (options.runId !== undefined) {
    await withSpan('agent.bounds', {
      'agent.run': options.runId,
      ...Object.fromEntries(declaredBounds.flatMap((plugin) => [
        ...(plugin.bounds?.tokens === undefined ? [] : [[`agent.plugin.${plugin.id}.tokens`, plugin.bounds.tokens] as const]),
        ...(plugin.bounds?.cost === undefined ? [] : [[`agent.plugin.${plugin.id}.cost`, plugin.bounds.cost.amount] as const, [`agent.plugin.${plugin.id}.currency`, plugin.bounds.cost.currency] as const]),
      ])),
    }, async () => undefined);
  }
  const contract = withAssertionContract(withManifestContract(manifest !== undefined ? graphContractOf(manifest) : EMPTY_CONTRACT));
  // The optional soft pause (owner's decision, 2026-11-30): the run's own store is where the spend it decides on lives,
  // so a restarted run reads the same figure, and a run that sets no threshold takes no pause at all. The pause writes
  // the run's control and its own record, which are graph writes, so it stands over the store's declared contract.
  const pauseDatabase = { transaction: options.database.transaction.bind(options.database), graphContract: contract };
  // The gate stands whenever this run could take a pause: a press that named a bound, or a resume that may add one to a run
  // paused by hand. A run that never had a threshold and is not resumed takes none (review ALX-2214).
  const pause = options.runId === undefined || (options.pauseAfterTokens === undefined && options.resume !== true && budget === undefined) ? undefined : new RunBudgetPause({
    run: options.runId,
    ...(options.pauseAfterTokens === undefined ? {} : { afterTokens: options.pauseAfterTokens }),
    // The run's own record is where a resume raises the bound: this gate is built before the resume lands, so it reads the
    // threshold again at every checkpoint instead of holding the one the press was made with.
    afterTokensOf: async () => (await readRunPauseSetting(pauseDatabase, options.runId!)).afterTokens,
    owner: pauseDatabase,
    observe: async () => await readRunObservedUsage(options.database, options.runId!),
  });
  const agentUsage = options.runId === undefined ? undefined : {
    run: options.runId,
    ...(budget === undefined ? {} : { budget }),
  };
  // Only the product's declarations introduce graph kinds.
  const kinds = contract.vertex.length === 0 && contract.edge.length === 0 ? false : { vertex: contract.vertex.map((kind) => kind.name), edge: contract.edge.map((kind) => kind.name) };
  if (preview === undefined && options.prepareContract !== undefined) await options.prepareContract(withManifestContract(contract), installedPlugins.map(({ id, version }) => ({ id, version })));
  if (preview === undefined) await createOneGraphSchema(options.database, withManifestContract(contract));
  // Read the run's existing spend once the graph schema is ready. Meters report only deltas from here on.
  if (pause !== undefined) await pause.initialize();
  // Building the registry loads the stages' own modules and their parsers: one span names what that cost.
  let pluginWiring:import('../fill/plugin-turns.js').PluginTurnWiring|undefined;
  const registry = await withSpan('fill.registry', { 'madarch.product': identity.name }, async (span) => {
    const held = createStageRegistry({
      // The product's plugins and the graph their turns read (decision 0035, items 15 and 20): the lock names the exact
      // version and closure, the manifest names the kinds and documents, and the store is where the file units stand.
      ...(manifest !== undefined
        ? { plugins: (pluginWiring={ ...(options.pluginAgent === undefined ? {} : { agent: options.pluginAgent }), language, productFolder: folder, get pinnedRepositories() { return pinnedCodeRepositories(); }, expectedCodeRepositories: read.product ? identity.repos.length : 1, manifest, locks, ...(admission === undefined ? {} : { declarations: admittedDeclarations(admission.declaration) }), owner: options.database, snapshots, ...(options.store === undefined ? {} : { traces: resolve(options.store, 'traces'), store: resolve(options.store) }), ...(options.prepareRepositoryInputs === undefined ? {} : { prepareRepositoryInputs: options.prepareRepositoryInputs }), contract, ...(options.paths === undefined ? {} : { paths: options.paths }), ...(options.releaseHashes === undefined ? {} : { releaseHashes: options.releaseHashes }), ...(options.targets === undefined ? {} : { targets: options.targets }), ...(manifest.journal?.debug === true ? { debug: true } : {}), ...(process.env['MADARCH_PLUGIN_CGROUP'] === undefined ? {} : { cgroupParent: process.env['MADARCH_PLUGIN_CGROUP'] }), ...(options.unconfined === true ? { unconfined: true } : {}), ...(agentUsage === undefined ? {} : { agentUsage }), ...(pause === undefined ? {} : { pause }) }) }
        : {}),
    });
    span.setAttribute('madarch.stages', held.all().length);
    return held;
  });
  const minutes = declaredBounds.flatMap(plugin => plugin.bounds?.minutes === undefined ? [] : [plugin.bounds.minutes]);
  const wiring: ProductFillWiring = {
    ...(minutes.length === 0 ? {} : { pluginMaxMinutes: Math.max(...minutes) }),
    graphContract: contract,
    operations:{setRunState:(runId,state,tx)=>setProductOperationRunState(options.database,withAssertionContract(withManifestContract(contract)),runId,state,tx),open:async({unit,plan,job,queue})=>{
      if(!pluginWiring)throw new Error(`${folder}/madarch/catalog.yaml:1: plugin operation requires declared product wiring`);
      const authority=pluginTurnAuthority(pluginWiring,plan.stageUnitId);
      const fullContract=withAssertionContract(withManifestContract(contract));
      const parents=await readSplitParents(options.database,unit.unitId,unit.generation);
      const opened=await withSpan('fill.operation.open',{},async()=>await options.database.transaction('write',async tx=>{
        const {binding:capability}=await startupBinding(tx,fullContract,authority?.sourceName ?? unit.stageId,authority?.permissions ?? []);
        const parentUids:string[]=[];
        for(const parent of parents)parentUids.push((await resolveOperationScope(tx,fullContract,capability,{runId:unit.runId,unitId:parent.unitId,generation:parent.generation})).unitUid);
        const scope=await resolveOperationScope(tx,fullContract,capability,{runId:unit.runId,unitId:unit.unitId,generation:unit.generation,scope:addressedCheckProducer(plan.stageUnitId),parentUids});
        await tx.query('SET CONSTRAINTS ALL IMMEDIATE');
        return {...scope,capability};
      }));
      return {sourceUid:opened.capability.sourceUid,unitUid:opened.unitUid,host:createOperationHost({owner:options.database,queue,job,contract:fullContract,capability:opened.capability,runUid:opened.runUid,unitUid:opened.unitUid,applicability:pluginWiring,fillScope:{runId:unit.runId,unitId:unit.unitId,generation:unit.generation}})};
    },replayDeferredOperation:async(request,ref)=>{
      // Only the run's finalizing barrier replays: its plan row records the roots it waits for, and the capability
      // handed to the writer is the ORIGINAL producer's, derived here from the product's declarations at the pinned
      // revision. The barrier itself is no producer and brings no permission of its own.
      if(request.plan.stageUnitId!==FINALIZE_RETIREMENTS_UNIT)throw new Error(`${folder}/madarch/catalog.yaml:1: only the finalizing barrier replays a deferred group; unit "${request.plan.stageUnitId}" asked for ${ref.unitId}/${ref.operationKey}/${ref.groupKey}`);
      if(!pluginWiring)throw new Error(`${folder}/madarch/catalog.yaml:1: deferred replay requires declared product wiring`);
      const authority=pluginTurnAuthority(pluginWiring,ref.unitId);
      if(authority===undefined)throw new Error(`${folder}/madarch/catalog.yaml:1: the deferred group "${ref.groupKey}" names "${ref.unitId}", which no declared plugin produces`);
      const fullContract=withAssertionContract(withManifestContract(contract));
      const roots=finalizeRetirementsScheduling(request.plan.scope).after;
      // The producer's grant is re-derived inside the replay's own transaction, once its attempt proved current and no
      // replay receipt stands: a stale attempt and an idempotent retry resolve nothing and write nothing, where a grant
      // resolved in a transaction of its own would state an operation and its author edge on every such call. The
      // binding names the replay's operation explicitly, so installing it states no second operation of its own.
      return await replayDeferredOperation({owner:options.database,queue:request.queue,job:request.job,contract:fullContract,
        barrier:{runId:request.unit.runId,unitId:request.unit.unitId,generation:request.unit.generation},
        capability:async tx=>(await startupBinding(tx,fullContract,authority.sourceName,authority.permissions,newUid())).binding,
        roots},ref);
    },openDeferred:async(request)=>{
      // The groups a barrier still has to finish: the roots its own row recorded as confirmed, and their sealed
      // descendants, less every group a replay under this unit already closed. One batched read of the store.
      if(request.plan.stageUnitId!==FINALIZE_RETIREMENTS_UNIT)throw new Error(`${folder}/madarch/catalog.yaml:1: only the finalizing barrier reads open deferred groups; unit "${request.plan.stageUnitId}" asked`);
      const roots=await readConfirmedRoots(options.database,request.unit.unitId,request.unit.generation);
      return await readOpenDeferred(options.database,{runId:request.unit.runId,unitId:request.unit.unitId,generation:request.unit.generation,roots});
    }},
    snapshot: () => {
      const stepPlan = admission !== undefined || pluginWiring === undefined || !workflow.ok || !workflow.stages.includes(PLUGIN_TURN_STAGE_ID)
        ? undefined : pluginTurnStepPlan(pluginWiring);
      if (stepPlan !== undefined) validateFillStepPlan(stepPlan, `${pluginWiring!.manifest.file}:1`);
      return {
        ...snapshotOf(identity, registry, readPins()),
        ...(options.targets === undefined ? {} : { targets: options.targets }),
        ...(options.press === undefined ? {} : { press: options.press }),
        ...(stepPlan === undefined || stepPlan.length === 0 ? {} : {
          stepPlan,
          pluginExecutors: Object.fromEntries([...(pluginWiring!.manifest.plugins?.values() ?? [])].flatMap(plugin =>
            plugin.declaration === undefined ? [] : [[plugin.declaration.name, plugin.declaration.agent === undefined ? 'plugin' as const : 'agent' as const]])),
        }),
      };
    },
    configuration: (): FillStageConfigurationRead => configurationOfWorkflow(workflow, stageConfiguration, registry),
    // Plugin reads use the orchestrator's recorder and replay inside the publication's transaction.
    graph: (_ref, transaction) => {
      const owner: FillDatabase = transaction === undefined ? options.database : {
        ...options.database,
        transaction: async (_kind, work) => await work(transaction as OuterTransaction),
        run: async (work) => await work(transaction as OuterTransaction),
      };
      // A plugin's file listing is what this run pins, and a CODE pin: the product's own checkout is held separately
      // and reaches no producer of code, so its stale graph files never become an `imports`
      // input (ALX-2113). The old facts of a renamed or unlinked repository stay in its producer's scope, which is where
      // `git`/`imports` retire them.
      const answerer = manifest !== undefined ? pluginGraphAnswerer({ owner, manifest, contract, pinnedRepositories: pinnedCodeRepositories() }, pluginGraphCache) : undefined;
      return { query: async (text) => {
        if (answerer === undefined) throw new Error('src/product/fill-stages.ts:1: plugin graph reads require the product kind declarations');
        return await answerPluginGraphQuery(answerer, text);
      } };
    },
    source: (): SnapshotSource => snapshots,
    // A plugin's answer publishes as the graph's claims inside the publication's own transaction (decision 0035, item 6).

    inputs: (ref) => inputsOf(registry, pins(), ref, pathSelection, unitInputs, manifest !== undefined ? { manifest, contract } : undefined),
  };
  const previewSteps: StagesFill['previewSteps'] = async steps => {
    pins();
    const definitions = admission?.steps ?? [];
    const limit = admission?.settings.maxUnits ?? definitions.length;
    const bounded = new Set(definitions.slice(0, limit).map(step => unitIdFor(step.stage, step.id)));
    const candidates = new Map(definitions.map(step => [unitIdFor(step.stage, step.id), step]));
    const dependencyOrder = fillStepDependencyOrder(definitions, `${manifest?.file ?? import.meta.path}:1`);
    const positions = new Map(dependencyOrder.map((key, index) => [key, index]));
    const verdicts = new Map<string, FillForecast>();
    const byDependency = steps.toSorted((left, right) =>
      (positions.get(left.stepKey) ?? steps.length) - (positions.get(right.stepKey) ?? steps.length));
    // Share one snapshot transaction across all step reuse checks instead of opening separate transactions per unit and read.
    await snapshotTransaction(options.database, async tx => {
      const snapshotDatabase: Parameters<typeof predictUnitReuse>[0]['database'] = {
        transaction: async (_kind, work) => await work(tx),
        graphContract: contract,
      };
      const reads = {
        database: snapshotDatabase,
        registry,
        graph: async (ref: UnitRef, executor?: Parameters<ProductFillWiring['graph']>[1]) => await wiring.graph(ref, executor ?? tx),
        inputs: async (ref: UnitRef) => await wiring.inputs(ref),
      };
      for (const step of byDependency) {
        const definition = candidates.get(step.unitId);
        if (step.stage === PLUGIN_TURN_STAGE_ID && definition?.id === FINALIZE_RETIREMENTS_UNIT) {
          verdicts.set(step.stepKey, { state: 'plan', cause: 'retirements are finalized separately for each run' });
          continue;
        }
        const decision = definition === undefined || step.kind === null || unread.length > 0 || !bounded.has(step.unitId) || (step.plugin !== null && !locks.has(step.plugin))
          ? { state: 'unknown' as const, cause: 'the complete unit scope is resolved at launch' }
          : await predictUnitReuse(reads, {
            stageId: step.stage, stageUnitId: definition.id, unitId: step.unitId, scope: step.kind, generation: 1,
          });
        verdicts.set(step.stepKey, decision.state === 'reuse' && step.dependsOn.some(key => verdicts.get(key)?.state !== 'reuse')
          ? { state: 'unknown', cause: 'a prerequisite can change the inputs of this step' }
          : decision);
      }
    });
    return steps.map(step => ({ ...step, forecast: verdicts.get(step.stepKey) }));
  };
  return { product, registry, wiring, kinds, unread: () => unread, previewSteps };
}

/**
 * What a run enables, as the orchestrator's configuration read (decision 0027):
 * the product's `fill.stages` entries as it wrote them, and every stage the
 * run's workflow does not name turned off (decision 0033, item 2: which stages a
 * run enables is its workflow's). A stage the product wrote a broken entry for is
 * passed on as written, so the registry names the fault instead of this reader
 * dropping it; a stage the workflow does not name keeps the product's other
 * fields and is disabled.
 */
function configurationOfWorkflow(workflow: FirstFillRead, written: FillStageConfigurationRead, registry: StageRegistry): FillStageConfigurationRead {
  if (!workflow.ok) {
    return { ok: false, errors: [{ file: workflow.refusal.file, line: workflow.refusal.line, path: '', message: workflow.refusal.message }] };
  }
  if (!written.ok) return written;
  const named = new Set(workflow.stages);
  const stages: Record<string, unknown> = Object.create(null);
  for (const stage of registry.all()) {
    const held = Object.prototype.hasOwnProperty.call(written.stages, stage.id) ? written.stages[stage.id] : undefined;
    const object = held !== null && typeof held === 'object' && !Array.isArray(held) ? held as Record<string, unknown> : undefined;
    if (object !== undefined) {
      stages[stage.id] = { ...object, enabled: named.has(stage.id) ? object['enabled'] ?? true : false };
      continue;
    }
    if (held !== undefined) {
      stages[stage.id] = held;
      continue;
    }
    if (!named.has(stage.id)) stages[stage.id] = { enabled: false };
  }
  return { ok: true, file: workflow.file, stages, lines: { ...written.lines } };
}

/** A repository a run could not pin, named where it stands: what the fill did for it, in words. */
export interface UnreadRepository {
  readonly repository: string;
  /** The checkout's full path. */
  readonly path: string;
  /** Why nothing was read of it: the state it is in, never a guess. */
  readonly reason: string;
}

/** What one run pins: the repositories it reads, and the ones it could not pin. */
interface PinnedRepositories {
  readonly pins: readonly RepositoryPin[];
  readonly unread: readonly UnreadRepository[];
}

/**
 * The repositories one run pins, in the manifest's own order: the product
 * repository first, then each code repository the manifest declares. A declared
 * repository whose folder is not a Git checkout is refused by name here, before
 * any stage plans a unit for it; a checkout that holds no commit yet is not a
 * refusal — it is named in `unread`, the run reads the other repositories, and
 * the answer says what it did for it (a repository added before its first
 * commit must not break the product's wiki).
 */
export function pinsOf(identity: ProductIdentity, product: boolean): PinnedRepositories {
  // A store names one repository by one id, and two checkouts that share a name are two
  // repositories. The id of the product's own repository is decided in one place, which the fill,
  // the wiring that resolves a unit's folder all read (`productRepositoryId`).
  const own = productRepositoryId(identity);
  const pins: RepositoryPin[] = [pinOf(own, product ? 'product' : 'code', identity.folder)];
  const unread: UnreadRepository[] = [];
  for (const repo of identity.repos) {
    const root = checkoutFolderOf(identity, repo.name);
    if (headCommitOf(root) === undefined) {
      unread.push({ repository: repo.name, path: root, reason: 'the checkout holds no commit yet' });
      continue;
    }
    pins.push(pinOf(repo.name, 'code', root, repo.branch));
  }
  return { pins, unread };
}

/**
 * The pins a code plugin and the fill agent read: every repository but the product's own checkout (ALX-1937, FR-005,
 * FR-006). The product checkout stays pinned for run identity and agent source reads.
 */
/** The code repositories among a run's pins: the snapshot reader's own answer (src/plugin/repository-snapshot.ts). */
export { codeRepositoryPins };

/** The product's own pin, when the run pinned it: its manifests and its own files are read from that commit. */
export function productRepositoryPin(pins: readonly RepositoryPin[]): RepositoryPin | undefined {
  return pins.find((pin) => pin.form === 'product');
}

/** One repository pinned at the commit its checkout's HEAD names. */
function pinOf(id: string, form: 'code' | 'product', root: string, defaultBranch?: string): RepositoryPin {
  const commit = readGit(root, ['rev-parse', 'HEAD'], id);
  const branch = defaultBranch ?? branchOf(root, id);
  const shallowFile = resolve(root, readGit(root, ['rev-parse', '--git-path', 'shallow'], id));
  const shallowBoundaries = existsSync(shallowFile) ? withSpanSync('fs.read', { 'file.path': shallowFile }, (span) => { const answer = readFileSync(shallowFile, 'utf8'); span.setAttribute('file.bytes', Buffer.byteLength(answer)); return answer; }).split('\n').filter(Boolean).sort(byCodePoint).join('\n') : '';
  const historyBoundaryHash = hashFillInput(shallowBoundaries);
  const url = sanitizeRepositoryUrl(readGit(root, ['remote', 'get-url', 'origin']) ?? '');
  return { id, form, root, commit, url, historyBoundaryHash, ...(branch === undefined ? {} : { defaultBranch: branch }) };
}

/**
 * The default branch a checkout was filled from: the branch `origin/HEAD` names where the checkout knows it, else the
 * branch HEAD stands on. A link-mode checkout often stands on a working branch; the default is what the repository's
 * own remote declares.
 */
function branchOf(root: string, _id: string): string | undefined {
  const remoteHead = readGit(root, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']);
  if (remoteHead !== undefined && remoteHead !== '') return remoteHead.startsWith('origin/') ? remoteHead.slice('origin/'.length) : remoteHead;
  const branch = readGit(root, ['symbolic-ref', '--short', 'HEAD']);
  if (branch === undefined || branch === '') return undefined;
  return branch;
}

/**
 * The folder a declared code repository stands in: `<the product>/repos/<name>`.
 * A checkout connected in `link` mode — what `madarch init` and `madarch repo
 * add` do by default — is a symbolic link or a directory junction at that path,
 * and git answers the *physical* folder, so the two are compared as folders and
 * never as text (the project's own rule, `sameFolder` in `src/product/git.ts`).
 */
function checkoutFolderOf(identity: ProductIdentity, name: string): string {
  const root = resolve(identity.folder, 'repos', name);
  const top = existsSync(root) ? readGit(root, ['rev-parse', '--show-toplevel']) : undefined;
  if (top === undefined || !sameFolder(top, root)) {
    raise(`the product ${identity.folder} declares the repository ${JSON.stringify(name)}, and ${root} is no Git checkout of its own: connect it with "madarch repo add ${name} <url>" or bootstrap the product`);
  }
  return root;
}




/**
 * The named inputs one unit's facts stand on. A unit's own bytes are what the
 * stages that compare blobs plan by (stages 1, 2, 3, 4 and 6 name a unit per
 * changed blob), so a unit whose scope names a repository path carries the blob
 * the pinned tree holds there: a commit that moved no other file inherits it, and
 * only the unit of the file that moved is computed again.
 *
 * A unit whose scope names no path reads its repository whole — stage 0's
 * snapshot of it, stage 5's clustering of its graph, stage 7's ancestry — so its
 * input is the commit of the repository it names.
 *
 * The resolution stage's units are the exception, and it is deliberate: a
 * resolution unit's facts stand on the symbols of the files it read, which the
 * wiring cannot name before the unit runs, and the stage's plan names the
 * importers of a file that moved (madarch-tzte.21.6). A digest of its own bytes
 * alone would let the orchestrator inherit such an importer's published
 * generation and keep edges that name symbols the new publication no longer
 * holds, so a resolution unit's input is the run's pins: a run on another commit
 * re-resolves the files its plan names.
 *
 * A plugin turn's unit names its kind, not a repository (`plugin-turns/disk:code.file`, and a partition's sealed
 * scope), so it reads every repository the run pins for its plugins. Its inputs are therefore two: the code
 * repositories' pins — what the plugins enumerate — and the lock of the one plugin the unit belongs to. The product's
 * own checkout stands in the pins for the run's source reads, and no producer of code reads it (the stage's version 12,
 * ALX-1937); a commit to the product's own files, or another plugin's lock, is therefore no reason to re-read the
 * partitions that did not move (madarch-aljjs). An agent turn may read the product's own files as its roots, so it
 * stands on every pin of the run instead.
 */
interface PluginUnitInputs {
  readonly locks: ReadonlyMap<string, PluginLockEntry>;
  readonly agents: ReadonlySet<string>;
  readonly executor: {
    readonly agent?: string | null;
    readonly model?: string | null;
    readonly reasoning?: string | null;
    readonly adapterRevision?: string;
  };
  readonly language: string;
}

async function inputsOf(registry: StageRegistry, pins: readonly RepositoryPin[], ref: UnitRef, pathSelection: string | undefined, plugins: PluginUnitInputs, declarations: RequestDeclarations | undefined): Promise<Readonly<Record<string, string>>> {
  const inputs: Record<string, string> = { stages: declaredStagesDigest(registry) };
  const plugin = ref.stageId === PLUGIN_TURN_STAGE_ID ? pluginOfUnit(ref.stageUnitId) : undefined;
  if (plugin !== undefined && plugins.agents.has(plugin)) {
    const { agent, model, reasoning, adapterRevision } = plugins.executor;
    const lock = plugins.locks.get(plugin);
    // An unresolved choice never proves that another run can inherit this result.
    inputs['agent-execution'] = agent == null || model == null || reasoning === undefined || adapterRevision === undefined || lock === undefined
      ? ''
      : canonicalJson({
        agentId: agent, modelId: model, reasoningId: reasoning,
        promptRevision: `${lock.closure}+${FILL_PROMPT_REVISION}`, answerSchemaRevision: FILL_ANSWER_SCHEMA_REVISION,
        adapterRevision, language: plugins.language,
      });
  }
  if (ref.stageId === PLUGIN_TURN_STAGE_ID && pathSelection !== undefined) inputs['path-selection'] = pathSelection;
  const path = pathOfScope(pins, ref.scope);
  if (path !== undefined) {
    const repository = repositoryOfScope(pins, ref.scope) ?? '';
    inputs['entry'] = blobOf(pins, repository, path);
  } else if (ref.stageId === PLUGIN_TURN_STAGE_ID) {
    const lock = plugin === undefined ? undefined : plugins.locks.get(plugin);
    if (lock !== undefined) inputs['plugin'] = `${lock.id}@${lock.version}+${lock.closure}`;
    inputs['repositories'] = onePinDigest(plugin !== undefined && plugins.agents.has(plugin) ? pins : codeRepositoryPins(pins), repositoryOfScope(pins, ref.scope));
    // The repositories and the lock name *what* the plugin reads; the product's own declarations name *how* it reads them,
    // and a request is built from both, so a declaration that shapes the request moves the unit's key (madarch-aljjs,
    // the review of ALX-3450).
    const kind = kindOfUnit(ref.stageUnitId);
    if (declarations !== undefined && kind !== undefined) inputs['declarations'] = requestDeclarationsDigest(declarations, kind);
  } else {
    // A unit whose scope names no path reads one repository whole: the digest of
    // *that* repository's pin, so a commit in one repository of a product with
    // several leaves the others' readings alone.
    inputs['pins'] = onePinDigest(pins, repositoryOfScope(pins, ref.scope));
  }
  return inputs;
}

/**
 * The plugin one plugin turn's unit belongs to, from the unit's planned name: `<plugin>:<kind>`, with a vertex selection
 * after `@` and a split's seal after `#`. A name that is no plugin's answers nothing, and such a unit then stands on the
 * code repositories alone.
 */
function pluginOfUnit(stageUnitId: string): string | undefined {
  const unit = addressedCheckProducer(stageUnitId).split('#')[0] ?? '';
  const cut = unit.indexOf(':');
  return cut <= 0 ? undefined : unit.slice(0, cut);
}

/**
 * The kind one plugin turn's unit belongs to, from the unit's planned name: `<plugin>:<kind>`, with a vertex selection
 * after `@` and a split's seal after `#`. A name that is no kind's answers nothing, and such a unit stands on no
 * declaration of the product's.
 */
function kindOfUnit(stageUnitId: string): string | undefined {
  const unit = addressedCheckProducer(stageUnitId).split('#')[0] ?? '';
  const cut = unit.indexOf(':');
  if (cut <= 0) return undefined;
  const kind = unit.slice(cut + 1).split('@')[0] ?? '';
  return kind === '' ? undefined : kind;
}

/**
 * The path one unit's scope names, where it names one: the scopes of the stages
 * that read a file are `<repository>:<path>` (the inventory's own form). The
 * modules stage's scope is `<repository>`, and the history stage's is its own
 * `repository:<name>@<commit>` — whose first leg is the word `repository`, so a
 * scope is read as a path only where its first leg is a repository this run pins,
 * the scope is not a history scope, and what follows is a repository path.
 * Anything else names no file, and its unit reads its repository whole.
 */
function pathOfScope(pins: readonly RepositoryPin[], scope: string): string | undefined {
  // The history stage's scope begins with the word `repository` and names a
  // commit, not a file: it is read by its own form and never as a path.
  if (scope.startsWith('repository:')) return undefined;
  const at = scope.indexOf(':');
  if (at < 0) return undefined;
  const repository = scope.slice(0, at);
  const path = scope.slice(at + 1);
  if (!pins.some((pin) => pin.id === repository)) return undefined;
  return isRepositoryPath(path) ? path : undefined;
}

/**
 * The repository one unit's scope reads whole: the repository its scope names —
 * `<repository>` for the snapshot and modules stages, `repository:<name>@<commit>`
 * for the history stage — or `undefined` where the scope names none this run
 * pins (a product whose name is no repository name never reaches here: the pins
 * refuse it). The history scope is read by its own form, so a repository named
 * `repository` cannot be taken for it.
 */
function repositoryOfScope(pins: readonly RepositoryPin[], scope: string): string | undefined {
  const held = pins.map((pin) => pin.id);
  if (held.includes(scope)) return scope;
  if (scope.startsWith('repository:')) {
    const name = scope.slice('repository:'.length).split('@')[0] ?? '';
    if (held.includes(name)) return name;
  }
  const at = scope.indexOf(':');
  const first = at < 0 ? scope : scope.slice(0, at);
  return held.includes(first) ? first : undefined;
}

/**
 * The blob the pinned tree holds at one unit's path, in the repository its scope
 * names — or, where the tree holds no such file (a path the commit no longer
 * holds, a folder, an unfiled name), a token saying so. A blob that moved moves
 * the unit's input; a path that left the tree moves it too, so a retraction is
 * planned and executed rather than inherited.
 */
function blobOf(pins: readonly RepositoryPin[], repository: string, path: string): string {
  const pin = pins.find((candidate) => candidate.id === repository);
  if (pin === undefined) {
    throw new Error(`the unit's scope names the repository ${JSON.stringify(repository)}, which the run does not pin: it pins ${pins.map((candidate) => JSON.stringify(candidate.id)).join(', ')}`);
  }
  const listed = readGit(pin.root, ['ls-tree', '-z', pin.commit, '--', path]);
  if (listed === undefined) return 'no-entry';
  // One tree entry: its mode, its type, its object id and its path.
  const [meta] = listed.split('\u0000');
  const object = (meta ?? '').split(/\s+/)[2];
  return object === undefined || object === '' ? 'no-entry' : object;
}

/**
 * The pinned product snapshot one run stands on, as fill-runtime's own shape
 * holds it: the product repository's own pin, because that is the repository a
 * person fills and the commit the run stands on. The other repositories' commits
 * are the pins themselves (see the module doc).
 */
function snapshotOf(identity: ProductIdentity, registry: StageRegistry, pins: readonly RepositoryPin[]): RunSnapshot {
  // The folder a fill was asked for is the commit the run stands on: its own repository's pin, whether the folder is a
  // product repository or a checkout that is no product.
  const own = productRepositoryPin(pins) ?? pins[0];
  if (own === undefined) {
    throw new Error(`the folder ${identity.folder} pins no repository, and every run stands on one: this is a defect of this module (src/product/fill-stages.ts, pinsOf)`);
  }
  return {
    repository: identity.folder,
    defaultBranch: own.defaultBranch ?? 'HEAD',
    commit: own.commit,
    registryHash: declaredStagesDigest(registry),
  };
}

/**
 * The digest of the run's pins, including origin and history availability, in code
 * point order of the ids. A pin whose commit moved moves it, which is what makes
 * a unit's own inputs move.
 */
function pinsDigest(pins: readonly RepositoryPin[]): string {
  return hashFillInput(JSON.stringify([...pins].sort((a, b) => byCodePoint(a.id, b.id)).map(pin => ({
    id: pin.id, commit: pin.commit, url: pin.url ?? '', historyBoundaryHash: pin.historyBoundaryHash ?? '',
  }))));
}

/**
 * The digest of one repository's pin, where the scope names one this run pins;
 * every pin where it does not (a scope that names no repository of this run is
 * still a unit of it, and the run's whole set is the honest answer then).
 */
function onePinDigest(pins: readonly RepositoryPin[], repository: string | undefined): string {
  if (repository === undefined) return pinsDigest(pins);
  return pinsDigest(pins.filter((pin) => pin.id === repository));
}

/** The product's declarations one plugin turn's request is built from: the manifest's kinds and the graph contract they make. */
interface RequestDeclarations {
  readonly manifest: KindsManifest;
  readonly contract: GraphContract;
}

/**
 * The product's own declarations that shape one plugin turn's request, as one digest — and nothing else (madarch-aljjs,
 * the review of ALX-3450). The code repositories and the plugin's own lock say *what* a turn reads and runs; the
 * product's declarations say *how*, and a request is built from both (`src/fill/plugin-turns.ts`, the request of a turn,
 * and `exclusionsOf` there). So a declaration that shapes a request moves the unit's key, and a page, a label, a view or
 * another plugin's prompt moves none of them: a commit to the product's own files keeps the inheritance this stage names.
 *
 * What of the declarations the request carries:
 *
 * - the unit kind's own `exclude` — the paths its producer leaves out — and the catalogue's own exclusions where the kind
 *   is the file kind; its `classes` (`classRules`), its `terms` (`patterns`) and its declared fields (`contract`);
 * - the exclusions of every kind keyed by a file path, which an edge's end adds to the same list (`exclusionsOf`);
 * - the declared vertex kinds and their key-edge roles (`outputKinds`, `declaredKeyEdges`) and the declared edge kinds
 *   (`edgeOutputs`, filtered by `declaredEdgeKinds`);
 * - the product's home kind, which the request names as its product entity.
 */
function requestDeclarationsDigest(declarations: RequestDeclarations, kindName: string): string {
  const { manifest, contract } = declarations;
  const file = resolveFileText(manifest);
  const kind = manifest.kinds.get(kindName);
  const exclusionsOf = (declaration: KindDecl): readonly string[] =>
    declaration.name === file.kind ? [...file.exclusions] : [...(declaration.exclude ?? [])];
  const home = homeKind(manifest);
  const answer = {
    kind: kind === undefined ? null : {
      name: kind.name,
      key: [...(kind.key ?? [])],
      exclude: exclusionsOf(kind),
      ...(kind.binding === undefined ? {} : { binding: kind.binding }),
      ...(kind.classes === undefined ? {} : { classes: kind.classes }),
      terms: [...(kind.terms ?? [])],
      fields: [...(kind.fields ?? [])].sort((left, right) => byCodePoint(left.name, right.name))
        .map((field) => [field.name, field.binding ?? null]),
    },
    pathExclusions: contract.vertex.filter((vertex) => vertex.name !== kindName && vertex.key.includes(file.path))
      .map((vertex) => [vertex.name, manifest.kinds.get(vertex.name)] as const)
      .sort((left, right) => byCodePoint(left[0], right[0]))
      .map(([name, declaration]) => [name, declaration === undefined ? [] : exclusionsOf(declaration)]),
    kinds: [...contract.vertex].sort((left, right) => byCodePoint(left.name, right.name))
      .map((vertex) => [vertex.name, (vertex.keyEdges ?? []).map((edge) => edge.role)] as const),
    edges: [...contract.edge.map((edge) => edge.name)].sort(byCodePoint),
    home: home?.name ?? null,
  };
  return hashFillInput(JSON.stringify(answer));
}

/** Optional reads accept a Git refusal or empty answer. Failure to run Git is always reported. */
function readGit(root: string, args: readonly string[]): string | undefined;
function readGit(root: string, args: readonly string[], id: string): string;
function readGit(root: string, args: readonly string[], id?: string): string | undefined {
  const result = runGitOutput(root, args);
  if (result.ok && result.output !== '') return result.output;
  const command = JSON.stringify(`git ${args.join(' ')}`);
  if (!result.ok && result.interrupted) raise(`could not run ${command} in ${root}: ${result.output}`);
  if (id === undefined) return undefined;
  const reason = result.ok ? 'Git returned no output' : result.output || 'Git exited without a diagnostic';
  return raise(`the repository ${JSON.stringify(id)} of the product stands in ${root}, and git could not read it: ${command} failed: ${reason}`);
}
