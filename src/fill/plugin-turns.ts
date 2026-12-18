import { addressedCheckProducer } from '../model/fill-addressed-check.js';
/**
 * The plugin turn (decision 0035, items 1, 6, 9, 15 and 16): one fill step that runs each plugin
 * the product holds for a kind, once for the kind. A unit is not a path: the plugin asks its host
 * for the file vertices its kind's documents match and for their content, which the files
 * producer stored in the graph by blob — a plugin that declared no filesystem right sees no
 * repository at all. The answer's terms become claims the graph's writer publishes in the
 * publication's own transaction.
 *
 * The stage names no product kind: the kinds, the plugins, the patterns and the lock are the
 * manifest's data, and a product that declares no plugin-filled kind plans no unit and runs no
 * process.
 */
import type { ExecutableDeclarations } from './admission.js';
import { fillProductProfile } from '../graph/product-profile.js';
import { declareProducerScope, storedApplicability, assertApplicability, assertProducedApplicability, cascadeApplicability } from '../graph/applicability.js';
import { readAgentUsageRows } from '../adapters/agent-usage.js';
import { AgentMeter, unitTokenShareOf, type AgentRunBudget, type AgentUsageStop } from './agent-meter.js';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { byCodePoint } from '../model/order.js';
import { fileRepositoryOf, resolveFileText, type FileTextRole } from '../knowledge/file-text-kind.js';
import { visibleSourcePath } from '../knowledge/product-pinned-source.js';
import { kindsInDependencyOrder, matchesAny, type KindDecl, type KindsManifest, type PluginDecl } from '../product/manifest/kinds.js';
import type { GraphContract } from '../graph/contract.js';
import { activeFileParentExistsIn, activeParentExistsIn, graphFiles, producerEdgeKeys, producerEntities, producerRepositoryEvidence, successfulPluginSnapshots, pluginSnapshotVertices, pluginGraphValues, pluginGraphValuesIn, type GraphValueAnswer, pluginPartitionOutcome, sdkReference, type PluginSnapshot } from '../graph/plugin-turns.js';
import { removedEdgeEnds, unevidencedAssertions, type EvidenceDeclaration } from '../graph/index.js';
import { readKindsAssertions, type AssertionRecordRequest } from '../graph/records.js';
import { generatedTableName, graphContractVersion } from '../graph/contract.js';
import { admitRetirements, applyPluginFacts, blockedRetirementsByGroup, recordedOperationDrafts, subjectUid, wireEvidence, type RecordedOperationSource, type WriteSubject } from '../graph/graph-writes.js';
import { matchingEdgePair, producerFacts, reconciliationEndpoint, unsupportedEvidenceTargets, type OwnedEdgePair } from '../graph/producer-facts.js';
import { pluginManifestLine, pluginRightsOf } from '../plugin/closure.js';
import { declarationOf, environmentOf } from '../plugin/capabilities.js';
import { lockedClosureOf } from '../plugin/dependency-store.js';
import { prepareRepositoryInputs } from '../plugin/repository-input.js';
import { withSpan, withSpanSync } from '../obs/trace.js';
import { noteSideBytes } from '../obs/retention.js';
import { pluginLogFolder, recordFileName } from './run-records.js';
import { agentNeedMessage, planManifestFill } from '../plugin/fill-declarations.js';
import { pluginInvocationAccess } from '../plugin/fill-access.js';
import type { GraphAnswerer, PluginValueRead, RequestLog } from '../plugin/host.js';
import { validateUnitResult, canonicalKey, canonicalEntity, compareEdgePositions, edgeInPartitionRange, edgePositionDiscriminator, ContractRefusal, contractRefusalOf, isContractRefusal } from '../plugin/results.js';
import { canonicalJson, canonicalJsonDigest } from '../model/canonical.js';
import type { PluginLockEntry } from '../plugin/lock.js';
import type { SnapshotSource } from '../plugin/repository-snapshot.js';
import { DEFAULT_SPLIT_BOUNDS, type FillStage, type StageContext, type StageExecutionResult } from './stage.js';
// What the stage states about itself is data of its own module (madarch-56a80), so a registry that only names the
// stage never pulls this one.
import { FINALIZE_RETIREMENTS_UNIT, PLUGIN_TURN_STAGE_ID, pluginTurnStageDeclaration } from './stages/plugin-turn-declaration.js';
import type { PluginAgentOptions, PluginAgentReport } from '../plugin/agent.js';
import { agentSummary } from './agent-summary.js';
import { requiredEntityRelations } from './commands/dispatch.js';
import type { FillCommandPort } from './commands/port.js';
import type { ReadRef } from '../graph/read-reference.js';
import { agentCommandTargets, agentTargetInScope } from './agent-command-targets.js';
import { startAgentGraph } from './attempt-api.js';
import { failure } from '../operations/contract.js';
import { AgentPhaseRecorder } from './agent-phase.js';
import type { AgentGraphReadSink } from './agent-exchange.js';
import { SubmissionRefused, createAgentSubmission, writerRefusalOf, type AgentSubmissionHost } from './agent-submit.js';
import { agentSourceReads } from '../plugin/agent-source.js';
import { UnitBoundStop } from './unit-bound.js';
import { TurnBreaker, breakerLimitsOf } from './turn-breaker.js';
import { SYSTEM_QUESTION } from '../graph/system-contract.js';
import { installsAgentQuestions, type AgentQuestionScope } from '../graph/agent-journal.js';
import { AgentJournalRecorder } from './agent-journal.js';
import type { RunBudgetPause } from './run-budget-pause.js';
import type { CatalogueAgentTask, PluginContractDeclaration, PluginEdgeRange, PluginFactsOperation } from '../plugin/protocol.js';
import { PluginEdgeResult } from '../plugin/protocol.js';
import { AttemptStaleError, readConfirmedSubmissionUidsIn, readUnitOperationFacts, readUnitSubmissionReceipts, readUnitSubmissionReceiptsIn, type OperationPrecondition } from '../graph/operation-host.js';

/** The store one turn reads and writes, as the graph's own reads name it: the process's one owner, never a second. */
export type GraphOwner = Parameters<typeof producerEntities>[0];

/** What the plugin turn reads: the product's manifest, its lock, its checkouts and the graph the fill writes. */
export interface PluginTurnWiring {
  readonly language?: string;
  readonly declarations?: ExecutableDeclarations;
  readonly addressedCheck?: StageContext['addressedCheck'];
  readonly sourceUid?: string;
  /**
   * Whether THIS run's plan holds the finalizing barrier (decision 0027, the stage barrier). A final `facts.apply` is
   * admitted only where it does (ALX-2107): without the barrier nothing would finish a deferred group, so a plugin that
   * asks for one in a normal product fill is refused. PR B of ALX-2101 leaves it unset, and PR C sets it with the plan
   * that adds `finalize-retirements` — one flag, so the plan and the admission can never disagree.
   */
  readonly finalReconciliation?: boolean;
  /** The runtime binds run, unit and principal; producers cannot choose authority. */
  readonly executeOperation?: <Result>(unit: string, key: string, request: unknown, apply: (tx: import('../history-types.js').OuterTransaction, context: import('../graph/operation-host.js').OperationWriteContext) => Promise<Result>, preconditions?: readonly OperationPrecondition[], agentSubmission?: true) => Promise<Result>;
  readonly openTextQuestion?: StageContext['openTextQuestion'];
  /**
   * This unit generation's graph identity: the subject its operation receipts stand under (madarch-47vw.11). The turn
   * counts the facts those receipts admitted, so a retry of a generation whose first attempt wrote its answer and ended
   * before its outcome reports the work the graph holds instead of nothing. Absent in a wiring with no graph identity (a
   * conformance probe, a fixture), where the turn reports what its own attempt wrote.
   */
  readonly operationUnitUid?: string;
  /** Host-owned adapter configuration, present only for a pressed agent fill. */
  readonly agent?: PluginAgentOptions;
  readonly productFolder: string;
  readonly expectedCodeRepositories?: number;
  readonly manifest: KindsManifest;
  /** The plugins the lock records, by id; a declared plugin the lock does not hold does not run. */
  readonly locks: ReadonlyMap<string, PluginLockEntry>;
  readonly owner: GraphOwner;
  readonly snapshots: SnapshotSource;
  /** Run-owned sanitized sources; the host still copies them privately for every invocation. */
  readonly prepareRepositoryInputs?: typeof prepareRepositoryInputs;
  /** Optional repository-path prefixes selected by this fill. */
  readonly paths?: readonly string[];
  /**
   * The repositories this run pins (ALX-2108): `graph.files` lists their files alone, so a renamed or unlinked repository
   * is no input of this run's turns while a producer's `ownFacts` still keeps what it stated there. Absent, a listing
   * answers every active file, as a stage fixture and a conformance probe ask it.
   */
  readonly pinnedRepositories?: readonly string[];
  /** The contract the manifest's declarations made: the file table the units are read from, the tables the claims go to. */
  readonly contract: GraphContract;
  /** The release closures trusted without approval; the build's own unless a test names its own. */
  readonly releaseHashes?: readonly string[];
  /**
   * The kinds this fill was asked for (decision 0035, items 11 and 31; madarch-stm0.6): their turns only, in this
   * dependency order, and with a vertex, the one entity of that kind's unit whose answer is published. Absent, the
   * fill takes every kind an enabled plugin declares it produces.
   */
  readonly targets?: { readonly kinds: readonly string[]; readonly vertex?: string; readonly requested?: readonly string[]; readonly pluginsOnly?: boolean };
  /**
   * The store's `traces` folder (madarch-64o5.88): every unit's plugin standard error is kept there beside the run's
   * trace, under `<run>.plugins/`, so the logs page reads it after the unit's scratch folder is gone. Left out, the
   * plugin's log stays only as long as the unit's scratch folder.
   */
  readonly traces?: string;
  /**
   * The product's machine store, where a plugin's dependency closure is restored from the release when the product's
   * repository does not carry it (`src/plugin/dependency-store.ts`, madarch-64o5.72). Left out, a plugin whose folder holds
   * no `node_modules` cannot resolve the packages it declares.
   */
  readonly store?: string;
  /** The cgroup the plugin runs under, when the machine delegates one (`MADARCH_PLUGIN_CGROUP`). */
  readonly cgroupParent?: string;
  /** This machine and its person chose to run plugins without isolation (decision 0038): the turn's own choice. */
  readonly unconfined?: boolean;
  readonly debug?: boolean;
  /**
   * The run's agent metering (madarch-stm0.4, decision 0035, item 22): the fill run's id, the counter the run's plugin
   * meters share and where a unit's spend is written. A unit whose plugin has an agent part hands each of its ACP
   * session updates to the meter; a unit without one metered nothing and writes nothing.
   */
  /**
   * The run's optional soft pause (owner's decision, 2026-11-30): once the run's observed spend reaches four fifths of
   * its threshold the agent reads the notice with its next tool answer, and at the threshold the run asks to pause.
   */
  readonly pause?: RunBudgetPause;
  readonly agentUsage?: {
    readonly run: string;
    /** The counter the whole fill run is held to, when the catalogue's cap declares one. */
    readonly budget?: AgentRunBudget;
    readonly operationAttempt?: { readonly generation: number; readonly attempt: number };
    readonly write?: StageContext['writeAgentUsage'];
    /** The turn's normalized journal, admitted as a best effort of its own (madarch-47vw.1). */
    readonly writeJournal?: StageContext['writeAgentJournal'];
  };
}

function declaredSupport(wiring: PluginTurnWiring, unit: PluginTurnUnit) {
  const requested = unit.plugin.declaration?.produces.find(output => output.kind === unit.kind.name)?.support;
  const vertices = new Map<string, readonly string[]>();
  for (const name of requested?.vertices ?? []) {
    if (name === unit.kind.name) continue;
    const vertex = unit.plugin.contract?.vertices.find(vertex => vertex.kind === name);
    const installed = wiring.manifest.kinds.get(name);
    if (vertex?.evidence?.immutable !== true || installed === undefined) throw new Error(`${unit.plugin.id}: support vertex ${name} must be an installed, declared immutable output`);
    const fields = vertex.fields.map(field => field.name);
    for (const name of fields) {
      const field = installed.fields?.find(field => field.name === name);
      if (field === undefined || (!field.producers?.includes(unit.plugin.id) && !(field.binding?.kind === 'plugin' && field.binding.plugin === unit.plugin.id))) throw new Error(`${unit.plugin.id}: support field ${vertex.kind}.${name} is not granted to this producer`);
    }
    vertices.set(name, fields);
  }
  const edges = new Set<string>();
  for (const kind of requested?.edges ?? []) {
    const edge = unit.plugin.contract?.edges.find(edge => edge.kind === kind);
    if (edge === undefined) throw new Error(`${unit.plugin.id}: support edge ${kind} is not declared`);
    // A plugin's output contract can include edges the product chose not to install.
    if (!wiring.contract.edge.some(edge => edge.name === kind)) continue;
    const from = typeof edge.from === 'string' ? [edge.from] : edge.from;
    const to = typeof edge.to === 'string' ? [edge.to] : edge.to;
    if (![...from, ...to].some(kind => vertices.has(kind) || (kind === unit.kind.name && unit.plugin.contract?.vertices.find(vertex => vertex.kind === kind)?.evidence?.immutable === true))) throw new Error(`${unit.plugin.id}: support edge ${kind} has no declared immutable support endpoint`);
    for (const endpoint of [...from, ...to]) if (!wiring.manifest.kinds.has(endpoint)) throw new Error(`${unit.plugin.id}: support edge ${kind} names uninstalled endpoint ${endpoint}`);
    edges.add(kind);
  }
  const ownKindSupport = requested?.vertices?.includes(unit.kind.name) === true && unit.plugin.contract?.vertices.find(vertex => vertex.kind === unit.kind.name)?.evidence?.immutable === true;
  return { vertices, edges, ownKindSupport };
}

function edgeOnlyOutput(unit: Pick<PluginTurnUnit, 'plugin' | 'kind'>) {
  return unit.plugin.declaration?.produces.find(output => output.kind === unit.kind.name)?.edgeOnly;
}

function installedEdgePairs(wiring: PluginTurnWiring, unit: PluginTurnUnit): readonly OwnedEdgePair[] {
  return (edgeOnlyOutput(unit)?.pairs ?? []).filter(pair => wiring.contract.edge.some(edge => edge.name === pair.kind));
}

/** A kind of a reserved capability is the engine's own metadata: a plugin never holds it as a grant, whatever it declares. */
function reservedKind(contract: GraphContract, kind: string): boolean {
  const declared = contract.vertex.find(held => held.name === kind) ?? contract.edge.find(held => held.name === kind);
  return declared?.reservedCapability === true;
}

function declarationsFor(wiring: Pick<PluginTurnWiring, 'manifest' | 'targets' | 'productFolder' | 'declarations'>): ExecutableDeclarations {
  return wiring.declarations ?? planManifestFill(wiring.manifest, wiring.productFolder, wiring.targets?.kinds, true, wiring.targets?.requested, wiring.targets?.pluginsOnly === true);
}

/** Runtime-only authority, resolved from the selected plugin declaration rather than producer input. */
export function pluginTurnAuthority(wiring: PluginTurnWiring, id: string): { sourceName: string; version: string; permissions: import('../graph/write.js').WriteCapability['permissions'] } | undefined {
  if (id.startsWith(MISSING_KIND_UNIT)) return undefined;
  // The run's finalizing barrier is a service root of the stage, not a plugin's output: it produces no fact and
  // holds no producer's capability. The groups it replays are written under the capability their own producer's
  // declaration grants, re-derived where the receipt is read (0027, the stage barrier).
  if (id === FINALIZE_RETIREMENTS_UNIT) return undefined;
  const unit = unitOf(wiring, id);
  const plan = declarationsFor(wiring);
  const fields = plan.outputs.get(unit.plugin.id)?.get(unit.kind.name) ?? [];
  const support = declaredSupport(wiring, unit);
  const edgeOnly = edgeOnlyOutput(unit) !== undefined;
  const pairs = installedEdgePairs(wiring, unit);
  return {
    sourceName: unit.plugin.id, version: unit.lock.version,
    permissions: [
      ...(edgeOnly ? [] : ['system.kind-applicability','system.applicability-product','system.applicability-kind']).map(kind => ({kind,properties:['*'],assert:true,retractOwn:true})),
      ...[...support.vertices].map(([kind, fields]) => ({ kind, properties: ['$exists', ...fields], assert: true, retractOwn: false })),
      ...(edgeOnly ? [] : [{ kind: unit.kind.name, properties: ['$exists', ...fields, ...(unit.kind.key ?? [])], assert: true, retractOwn: true }]),
      ...(unit.plugin.contract?.edges ?? []).filter(edge => !edgeOnly || pairs.some(pair => pair.kind === edge.kind)).map(edge => ({ kind: edge.kind, properties: ['$exists', ...edge.fields.map(field => field.name)], assert: true, retractOwn: true })),
    ].filter(permission => !reservedKind(wiring.contract, permission.kind)),
  };
}

/**
 * A final batch names each of its groups once: a duplicate canonical key would let a safe group overwrite a blocked
 * sibling's answer, so the host refuses the whole batch instead (ALX-2107).
 */
export function assertUniqueGroupKeys(groups: readonly { readonly key: string }[], location: string): void {
  const keys = new Set<string>();
  for (const group of groups) {
    if (keys.has(group.key)) throw new Error(`${location}: DUPLICATE_GROUP_KEY the final batch names the group key ${group.key} twice`);
    keys.add(group.key);
  }
}

/** One unit of a plugin's turn: its selected output kind and declared producer. */
export interface PluginTurnUnit {
  readonly id: string;
  readonly plugin: PluginDecl;
  readonly kind: KindDecl;
  readonly lock: PluginLockEntry;
  /** The document patterns the plugin's kinds name; the plugin also knows its own contract's patterns. */
  readonly patterns: readonly string[];
}

/** Whether a plugin declares output for a kind, regardless of its implementation or bindings. */
function fills(plugin: PluginDecl, kind: KindDecl): boolean {
  return plugin.declaration?.produces.some((output) => output.kind === '*' || output.kind === kind.name) === true;
}

/** The declaration-owned producer plugins of one kind, using the same matcher as turn planning. */
export function pluginsFillingKind(manifest: KindsManifest, kindName: string): string[] {
  const kind = manifest.kinds.get(kindName);
  return kind === undefined ? [] : [...(manifest.plugins?.values() ?? [])].filter(plugin => plugin.declaration?.produces.some(output => (output.kind === '*' || output.kind === kindName) && output.edgeOnly === undefined)).map((plugin) => plugin.id).sort(byCodePoint);
}

/** The plugin's kinds in the manifest, the earliest in the dependency order first. */
function outputKindsOf(manifest: KindsManifest, plugin: PluginDecl): KindDecl[] {
  const rank = new Map(kindsInDependencyOrder(manifest).map((name, at) => [name, at] as const));
  return [...manifest.kinds.values()].filter((kind) => fills(plugin, kind))
    .sort((left, right) => (rank.get(left.name) ?? 0) - (rank.get(right.name) ?? 0) || byCodePoint(left.name, right.name));
}

/**
 * The paths a unit's answer leaves out: the ones its own kind declares, and the ones the kinds its edges end at declare.
 * A path the product excludes has no vertex, because no producer publishes it (madarch-64o5.83), so an edge that names
 * one is a reference the publication cannot answer: the unit that writes the edge has to know the exclusions of the
 * kind at its end (madarch-64o5.74). Only a path places an endpoint's entities, which its key says by naming the role
 * the catalogue calls a file's path; an exclusion a kind keyed otherwise declares names no path of these edges.
 */
function exclusionsOf(unit: KindDecl, edgeOutputs: readonly { readonly from: string; readonly to: string }[], manifest: KindsManifest): readonly string[] | undefined {
  const file = resolveFileText(manifest);
  const patterns: string[] = [];
  const add = (decl: KindDecl): void => {
    for (const pattern of (decl.name === file.kind ? file.exclusions : decl.exclude ?? [])) if (!patterns.includes(pattern)) patterns.push(pattern);
  };
  add(unit);
  for (const edge of edgeOutputs) for (const end of new Set([edge.from, edge.to])) {
    if (end === unit.name) continue;
    const kind = manifest.kinds.get(end);
    if (kind === undefined || kind.key?.includes(file.path) !== true) continue;
    add(kind);
  }
  return patterns.length === 0 ? undefined : patterns;
}

/** One unit's id: its plugin and its kind, so a worker of any process derives it again. */
export function pluginTurnUnitId(plugin: string, kind: string, vertex?: string): string {
  return `${plugin}:${kind}${vertex === undefined ? '' : `@${vertex}`}`;
}

/** A vertex selector scopes only its own kind, never the prerequisite units it needs. */
function selectedVertex(wiring: Pick<PluginTurnWiring, 'targets'>, kind: string): string | undefined {
  const vertex = wiring.targets?.vertex;
  return vertex !== undefined && vertex.slice(0, vertex.indexOf(':')) === kind ? vertex : undefined;
}

export function applicabilityAncestors(manifest: KindsManifest, kind: string): ReadonlySet<string> {
  const kinds = new Set([kind]);
  for (const name of kinds) for (const dep of manifest.kinds.get(name)?.applicability?.dependencies ?? []) kinds.add(dep);
  return kinds;
}

/** Agent turns wait for selected deterministic producers that can change their applicability. */
export function applicabilityRefreshes(wiring: Pick<PluginTurnWiring, 'manifest' | 'targets'>, plan: Pick<ExecutableDeclarations, 'outputs' | 'unitPredecessors'>): Map<string, string[]> {
  const deterministic = new Map<string, string[]>();
  const inputs = new Map<string, string[]>();
  const agents: { id: string; kind: KindDecl }[] = [];
  for (const [name, outputs] of plan.outputs) {
    const plugin = wiring.manifest.plugins!.get(name)!;
    for (const nameOfKind of outputs.keys()) {
      const kind = wiring.manifest.kinds.get(nameOfKind)!;
      const id = plannedPluginTurnId(wiring, name, kind.name);
      const before = plan.unitPredecessors(name, kind.name).map(dep => plannedPluginTurnId(wiring, dep.plugin, dep.kind));
      inputs.set(id, before);
      if (plugin.declaration?.agent !== undefined) agents.push({ id, kind });
      else if (edgeOnlyOutput({ plugin, kind }) === undefined) {
        deterministic.set(kind.name, [...(deterministic.get(kind.name) ?? []), id]);
      }
    }
  }
  const waits = new Map<string, string[]>();
  for (const { id, kind } of agents.sort((a, b) => byCodePoint(a.id, b.id))) {
    const candidates = [...applicabilityAncestors(wiring.manifest, kind.name)].flatMap(name => deterministic.get(name) ?? []).sort(byCodePoint);
    for (const candidate of candidates) {
      // A producer that itself needs this agent cannot refresh its mark before the agent runs.
      const preceding = new Set([candidate]);
      for (const unit of preceding) {
        if (unit === id) break;
        for (const dep of inputs.get(unit) ?? []) preceding.add(dep);
      }
      if (preceding.has(id)) continue;
      inputs.get(id)!.push(candidate);
      const refreshes = waits.get(id) ?? [];
      refreshes.push(candidate);
      waits.set(id, refreshes);
    }
  }
  return waits;
}

function declaredPluginTurns(
  wiring: Pick<PluginTurnWiring, 'manifest' | 'targets'>,
  plan: Pick<ExecutableDeclarations, 'order' | 'outputs'>,
) {
  return plan.order.flatMap(name => {
    const plugin = wiring.manifest.plugins!.get(name)!;
    return outputKindsOf(wiring.manifest, plugin)
      .filter(kind => plan.outputs.get(name)?.has(kind.name) === true)
      .map(kind => ({ id: plannedPluginTurnId(wiring, name, kind.name), plugin, kind }));
  });
}

/** One unit per selected output kind of every declared producer. Missing locks refuse the plan. */
export async function planPluginTurns(wiring: PluginTurnWiring): Promise<PluginTurnUnit[]> {
  const applicability = await fillProductProfile(wiring.owner, wiring.contract, wiring, wiring.snapshots, wiring.expectedCodeRepositories);
  const plan = declarationsFor(wiring);
  const refreshes = plan.refreshes ?? applicabilityRefreshes(wiring, plan);
  for (const name of plan.order) {
    if (wiring.locks.has(name)) continue;
    const plugin = wiring.manifest.plugins!.get(name)!;
    const file = plugin.declarationFile ?? join(wiring.productFolder, plugin.path ?? '', 'plugin.json');
    throw new Error(`${file}:1: selected producer ${name} has no enabled lock; enable its producer`);
  }
  const units = declaredPluginTurns(wiring, plan).map(({ id, plugin, kind }): PluginTurnUnit => ({
    id, plugin, kind, lock: wiring.locks.get(plugin.id)!, patterns: [...new Set(kind.terms ?? [])],
  }));
  if (wiring.agent === undefined) {
    const agentUnits = units.filter(unit => unit.plugin.declaration?.agent !== undefined);
    const needs = plan.agentNeeds.filter(need => agentUnits.some(unit => unit.kind.name === need.kind));
    if (needs.length > 0) {
      const marks = applicability ?? await storedApplicability(wiring.owner,wiring.contract,wiring);
      const required = needs.filter(need => agentUnits.some(unit => unit.kind.name === need.kind &&
        (edgeOnlyOutput(unit) !== undefined || refreshes.has(unit.id) ||
          !marks.some(mark => mark.kind === need.kind && mark.state === 'inapplicable'))));
      if (required.length > 0) throw new Error(`${wiring.manifest.file}:1: ${agentNeedMessage(required)}`);
    }
  }
  return units;
}

/**
 * The fields whose opinions must carry evidence (madarch-stm0.7.1, piece 4), as the product's plugins declare them in
 * their contracts: one declaration per kind and producer, naming the evidence-required fields and the table the
 * declarations made for the kind. A field whose contract says nothing is not here, and so is never reported.
 */
function evidenceDeclarations(manifest: KindsManifest): EvidenceDeclaration[] {
  const declarations: EvidenceDeclaration[] = [];
  for (const plugin of [...(manifest.plugins?.values() ?? [])].sort((left, right) => byCodePoint(left.id, right.id))) {
    const contract = plugin.contract;
    if (contract === undefined) continue;
    for (const vertex of contract.vertices) {
      const kind = manifest.kinds.get(vertex.kind);
      if (kind === undefined) continue;
      const fields = vertex.fields.filter((field) => field.evidence === true && kind.fields?.some((declared) => declared.name === field.name) === true).map((field) => field.name);
      if (fields.length === 0) continue;
      const storageKind = vertex.kind;
      declarations.push({ kind: storageKind, table: generatedTableName(storageKind, 'vertex'), producer: plugin.id, fields, key: kind.key ?? [] });
    }
  }
  return declarations;
}

/** The unit a worker re-derives from its id, against the manifest it reads itself. */
function unitOf(wiring: PluginTurnWiring, id: string): PluginTurnUnit {
  const producerId = addressedCheckProducer(id);
  const cut = producerId.indexOf(':');
  if (cut < 0) throw new Error(`${import.meta.path}:1: the unit id ${JSON.stringify(id)} is no plugin turn: it is <plugin>:<kind>`);
  const rest = producerId.slice(cut + 1).split('#')[0]!;
  const plugin = wiring.manifest.plugins?.get(producerId.slice(0, cut));
  const lock = plugin === undefined ? undefined : wiring.locks.get(plugin.id);
  const at = rest.indexOf('@');
  const kindName = at < 0 ? rest : rest.slice(0, at);
  const kind = wiring.manifest.kinds.get(kindName);
  const patterns = [...new Set(kind?.terms ?? [])];
  if (kind === undefined || plugin === undefined || lock === undefined || !fills(plugin, kind)) {
    throw new Error(`${import.meta.path}:1: the unit ${JSON.stringify(id)} names a plugin or a kind the manifest no longer declares, or a plugin the lock no longer holds`);
  }
  return { id, plugin, kind, lock, patterns };
}

/** The plugin names a pinned source; lineage names its declared graph endpoint (0039 item 14). */
const draftEvidence = wireEvidence;

/** One drafted vertex as the graph names the entity: `<kind>:<its key values in the contract's order, joined by /">`. */
function entityIdOf(wiring: PluginTurnWiring, kind: string, key: import('../plugin/protocol.js').PluginKeyValues): string | undefined {
  const ref = { kind, key };
  const vertex = wiring.contract.vertex.find((held) => held.name === ref.kind);
  if (vertex === undefined) return undefined;
  const values = vertex.key.map((field) => String(ref.key[field] ?? ''));
  return `${ref.kind}:${values.join('/')}`;
}


async function producerOwnFacts(wiring: Pick<PluginTurnWiring, 'owner' | 'manifest' | 'contract' | 'sourceUid'>,
  query: Parameters<NonNullable<GraphAnswerer['ownFacts']>>[0], scope?: Parameters<typeof producerFacts>[5]) {
  const producerId = addressedCheckProducer(query.unitId);
  const separator = producerId.indexOf(':');
  const producer = producerId.slice(0, separator);
  const kindName = producerId.slice(separator + 1).split('@')[0]!.split('#')[0]!;
  const plugin = wiring.manifest.plugins?.get(producer);
  const kind = wiring.manifest.kinds.get(kindName);
  if (separator < 0 || plugin === undefined || kind === undefined || !fills(plugin, kind)) throw new Error(`${import.meta.path}:218: invalid own-facts unit ${query.unitId}`);
  // 0039 item 2: a key edge is the child's identity, written with its key, never an edge the producer answers;
  // reconciliation must not withdraw it merely because the extract names no such edge of its own.
  const keyEdges = new Set(wiring.contract.vertex.flatMap((vertex) => (vertex.keyEdges ?? []).map((role) => role.edge)));
  const edges = [...new Set((scope?.ownedEdges ?? []).map(edge => edge.kind))].filter(kind => !keyEdges.has(kind));
  if (wiring.sourceUid === undefined) throw new Error(`${import.meta.path}:1: authenticated producer source is unavailable`);
  const facts = await producerFacts(wiring.owner, wiring.contract, wiring.sourceUid, scope?.edgeOnly === true ? [] : [kindName], edges, scope);
  const supportBinding = wiring.manifest.semanticBindings?.get('evidence-support');
  const aboutBinding = supportBinding?.edges?.['about'];
  return {
    ...facts,
    ...(supportBinding !== undefined && aboutBinding !== undefined ? { evidenceSupport: { kind: supportBinding.kind, edgeKind: aboutBinding.kind, direction: aboutBinding.direction } } : {}),
  };
}

/**
 * The graph the host answers a plugin's reads from: the file vertices its pattern names, and a file's content as the
 * files producer stored it. The plugin never sees a folder (decision 0035, item 9). The host records each request it
 * answers — and each it refuses — in the unit's `RequestLog`, so the answerer states no sizes of its own.
 */
type SnapshotVertex = import('../plugin/protocol.js').PluginEntityRef & {
  readonly values: Readonly<Record<string, unknown>>;
  readonly assertionUids: Readonly<Record<string, string>>;
};
type FileEntry = { readonly path: string; readonly repository?: string | undefined; readonly reference: import('../plugin/protocol.js').PluginEntityRef };
type ValueWithAssertion = Awaited<ReturnType<NonNullable<PluginAgentOptions['readFileFact']>>>;
type PluginGraphReader = GraphAnswerer & {
  readonly valueWithAssertion?: (...args: Parameters<GraphAnswerer['value']>) => Promise<ValueWithAssertion>;
};

export function createPluginGraphCache() {
  return {
    vertices: new Map<string, Promise<Map<string, SnapshotVertex>>>(),
    files: new Map<string, Promise<{ readonly all: readonly FileEntry[]; readonly byPath: ReadonlyMap<string, readonly FileEntry[]>; readonly patterns: Map<string, readonly FileEntry[]> }>>(),
  };
}

function memoize<Answer>(cache: Map<string, Promise<Answer>>, key: string, read: () => Promise<Answer>): Promise<Answer> {
  let held = cache.get(key);
  if (held === undefined) {
    held = read().catch(error => { cache.delete(key); throw error; });
    cache.set(key, held);
  }
  return held;
}

export function pluginGraphAnswerer(wiring: Pick<PluginTurnWiring, 'owner' | 'manifest' | 'contract' | 'sourceUid' | 'pinnedRepositories'>, cache = createPluginGraphCache()): PluginGraphReader {
  const fileText = resolveFileText(wiring.manifest);
  const pinned = wiring.pinnedRepositories === undefined ? undefined : new Set(wiring.pinnedRepositories);
  const vertices = (snapshot: import('../graph/plugin-turns.js').PluginSnapshot, kind: string, keysOnly = false) => {
    const identity = canonicalJsonDigest({ snapshot, kind, keysOnly });
    return memoize(cache.vertices, identity, async () => new Map((await pluginSnapshotVertices(wiring.owner, snapshot, kind, keysOnly, { includeAssertionUids: true, contract: wiring.contract })).map((row) => {
      const reference = sdkReference({ kind, key: row.key, ...(row.keyEdges === undefined ? {} : { keyEdges: row.keyEdges }) });
      return [canonicalEntity(reference), { ...row, ...reference }];
    })));
  };
  const readValue = async (includeAssertion: boolean, ...[kind, key, field, keyEdges, snapshot]: Parameters<GraphAnswerer['value']>): Promise<ValueWithAssertion> => {
    if (snapshot == null) {
      const [answer] = await pluginGraphValues(wiring.owner, wiring.contract, kind, field, [{ key, ...(keyEdges == null ? {} : { keyEdges }) }], includeAssertion);
      if (!answer!.ok) throw new Error(answer!.message);
      const { value, assertionUid } = answer!;
      return { value, ...(assertionUid === undefined ? {} : { assertionUid }) };
    }
    const declaration = wiring.contract.vertex.find(vertex => vertex.name === kind);
    const keysOnly = declaration?.evidence?.immutable === true && declaration.key.includes(field);
    const vertex = (await vertices(snapshot, kind, keysOnly)).get(canonicalEntity({ kind, key, ...(keyEdges == null ? {} : { keyEdges }) }));
    const value = vertex?.key[field] ?? vertex?.values[field] ?? null;
    const assertionUid = includeAssertion ? vertex?.assertionUids[field] : undefined;
    return { value, ...(assertionUid === undefined ? {} : { assertionUid }) };
  };
  const value: GraphAnswerer['value'] = async (...args) => (await readValue(false, ...args)).value;
  return {
    ownFacts: async (query) => producerOwnFacts(wiring, query),
    files: async (pattern, snapshot, paths) => {
      const matches = (file: FileEntry): boolean => visibleSourcePath(file.path, fileText.exclusions) && matchesAny([pattern], file.path);
      const compare = (left: FileEntry, right: FileEntry): number => byCodePoint(left.repository ?? '', right.repository ?? '') || byCodePoint(left.path, right.path);
      let files: readonly FileEntry[];
      if (snapshot === undefined) {
        const wanted = paths === undefined ? undefined : new Set(paths);
        const matchesPath = wanted === undefined && (pattern === '**' || pattern === '**/*') ? undefined
          : (path: string) => (wanted === undefined || wanted.has(path)) && matchesAny([pattern], path);
        files = await graphFiles(wiring.owner, wiring.contract, {
          manifest: wiring.manifest,
          ...(pinned === undefined ? {} : { repositories: [...pinned] }),
          ...(matchesPath === undefined ? {} : { matchesPath }),
        });
        if (matchesPath === undefined) files = files.filter(matches);
      } else {
        const identity = canonicalJsonDigest({ snapshot, ...(wiring.pinnedRepositories === undefined ? {} : { repositories: wiring.pinnedRepositories }) });
        const index = await memoize(cache.files, identity, async () => {
          const all: FileEntry[] = [];
          const byPath = new Map<string, FileEntry[]>();
          for (const vertex of (await vertices(snapshot, fileText.kind)).values()) {
            const reference = sdkReference(vertex);
            const path = reference.key[fileText.path] ?? vertex.values[fileText.path];
            if (typeof path !== 'string') throw new Error(`${wiring.manifest.file}:1: ${fileText.kind} snapshot has no text in ${fileText.path}`);
            const repository = fileRepositoryOf(fileText, reference.keyEdges ?? {});
            if (pinned !== undefined && (repository === undefined || !pinned.has(repository))) continue;
            const entry = { path, repository, reference };
            all.push(entry);
            const held = byPath.get(entry.path);
            if (held === undefined) byPath.set(entry.path, [entry]);
            else held.push(entry);
          }
          return { all: all.sort(compare), byPath, patterns: new Map<string, readonly FileEntry[]>() };
        });
        if (paths !== undefined) {
          files = [...new Set(paths)].flatMap(path => index.byPath.get(path) ?? []).filter(matches).sort(compare);
        } else {
          let held = index.patterns.get(pattern);
          if (held === undefined) {
            held = index.all.filter(matches);
            index.patterns.set(pattern, held);
          }
          files = held;
        }
      }
      return files.map(file => file.reference);
    },
    value,
    valueWithAssertion: (...args) => readValue(true, ...args),
    values: async reads => {
      const groups = new Map<string, { indices: number[]; lookups: PluginValueRead[] }>();
      const answers: GraphValueAnswer[] = [];
      const capture = async (work: () => Promise<void>, indices: readonly number[]): Promise<void> => {
        try { await work(); }
        catch (error) {
          for (const index of indices) answers[index] = { ok: false, message: error instanceof Error ? error.message : String(error) };
        }
      };
      const tasks: Promise<void>[] = [];
      for (const [index, lookup] of reads.entries()) {
        if (lookup.snapshot !== undefined) {
          tasks.push(capture(async () => { answers[index] = { ok: true, value: await value(lookup.kind, lookup.key, lookup.field, lookup.keyEdges, lookup.snapshot) }; }, [index]));
          continue;
        }
        const key = JSON.stringify([lookup.kind, lookup.field]);
        const group = groups.get(key) ?? { indices: [], lookups: [] };
        group.indices.push(index);
        group.lookups.push(lookup);
        groups.set(key, group);
      }
      for (const { indices, lookups } of groups.values()) {
        tasks.push(capture(async () => {
          const { kind, field } = lookups[0]!;
          const batch = await pluginGraphValues(wiring.owner, wiring.contract, kind, field, lookups);
          for (const [offset, index] of indices.entries()) answers[index] = batch[offset]!;
        }, indices));
      }
      await Promise.all(tasks);
      return answers;
    },
    // The writer's consistency records (madarch-stm0.7.1, pieces 2 and 4), one bounded page at a time: the plugin asks
    // by name, and the store is read here, in the fill's own layer, never by the plugin.
    removedEnds: async (query) => {
      const page = await removedEdgeEnds(wiring.owner, query);
      return { edges: page.rows, ...(page.next === undefined ? {} : { next: page.next }) };
    },
    unevidenced: async (query) => {
      const page = await unevidencedAssertions(wiring.owner, evidenceDeclarations(wiring.manifest), query);
      return { assertions: page.rows, ...(page.next === undefined ? {} : { next: page.next }) };
    },
  };
}

/** Replay the same plugin read during execution, publication, and cache validation. */
export async function answerPluginGraphQuery(answerer: PluginGraphReader, text: string): Promise<readonly unknown[]> {
  const request = JSON.parse(text) as { read: string; method: keyof PluginGraphReader; args: unknown[] };
  if (request.read !== 'plugin') throw new Error(`${import.meta.path}:1: expected a plugin graph read`);
  switch (request.method) {
    case 'files': {
      const [pattern, snapshot, paths] = request.args as Parameters<GraphAnswerer['files']>;
      return [await answerer.files(pattern, snapshot ?? undefined, paths)];
    }
    case 'value': return [await answerer.value(...request.args as Parameters<GraphAnswerer['value']>)];
    case 'valueWithAssertion': return [await answerer.valueWithAssertion!(...request.args as Parameters<GraphAnswerer['value']>)];
    case 'values': {
      const reads = request.args[0] as readonly PluginValueRead[];
      if (answerer.values !== undefined) return [await answerer.values(reads)];
      return [await Promise.all(reads.map(async ({ kind, key, field, keyEdges, snapshot }): Promise<GraphValueAnswer> => {
        try {
          return { ok: true, value: await answerer.value(kind, key, field, keyEdges, snapshot) };
        } catch (error) {
          return { ok: false, message: error instanceof Error ? error.message : String(error) };
        }
      }))];
    }
    case 'removedEnds': return [await answerer.removedEnds!(...request.args as Parameters<NonNullable<GraphAnswerer['removedEnds']>>)];
    case 'unevidenced': return [await answerer.unevidenced!(...request.args as Parameters<NonNullable<GraphAnswerer['unevidenced']>>)];
    default: throw new Error(`${import.meta.path}:1: unknown plugin graph read`);
  }
}

export function trackedPluginAnswerer(graph: { query(text: string): Promise<readonly unknown[]> }): PluginGraphReader {
  const read = async <T>(method: keyof PluginGraphReader, args: readonly unknown[]): Promise<T> => {
    const supplied = [...args];
    while (supplied.length > 0 && supplied[supplied.length - 1] === undefined) supplied.pop();
    return (await withSpan('graph.plugin-turns.trackedPluginAnswerer', {}, async () => await graph.query(JSON.stringify({ read: 'plugin', method, args: supplied }))))[0] as T;
  };
  // The host grants each read before it reaches this answerer. Record and replay concurrent lookups together without
  // changing the plugin protocol, the requested snapshots, or the answer to any one lookup.
  const pending: {
    readonly lookup: PluginValueRead;
    readonly resolve: (answer: unknown) => void;
    readonly reject: (error: unknown) => void;
  }[] = [];
  const flush = (): void => {
    const batch = pending.splice(0, 128);
    if (pending.length > 0) setImmediate(flush);
    if (batch.length === 1) {
      const { lookup: { kind, key, field, keyEdges, snapshot }, resolve, reject } = batch[0]!;
      void read('value', [kind, key, field, keyEdges, snapshot]).then(resolve, reject);
      return;
    }
    void read<readonly GraphValueAnswer[]>('values', [batch.map(entry => entry.lookup)]).then(answers => {
      if (!Array.isArray(answers) || answers.length !== batch.length) {
        for (const entry of batch) entry.reject(new Error('the graph returned the wrong number of plugin values'));
        return;
      }
      for (const [index, entry] of batch.entries()) {
        const answer = answers[index]!;
        if (answer.ok) entry.resolve(answer.value);
        else entry.reject(new Error(answer.message));
      }
    }, error => { for (const entry of batch) entry.reject(error); });
  };
  return {
    files: (...args) => read('files', args),
    valueWithAssertion: (...args) => read('valueWithAssertion', args),
    value: (kind, key, field, keyEdges, snapshot) => new Promise((resolve, reject) => {
      if (pending.length === 0) setImmediate(flush);
      pending.push({ lookup: { kind, key, field, keyEdges, snapshot }, resolve, reject });
    }),
    removedEnds: (...args) => read('removedEnds', args),
    unevidenced: (...args) => read('unevidenced', args),
  };
}

/**
 * The hard loop breaker of one plugin turn (owner's decision, 2026-11-30): its bounds come from the unit's own plan —
 * the output kinds it fills, the relations it may state and the fields of its named outputs.
 * It is created for every attempt of an agent unit and no other: a deterministic turn makes no tool call to guard.
 */
function pluginUnitBreaker(unit: PluginTurnUnit, outputs: { readonly vertices: readonly { readonly fields: readonly unknown[] }[]; readonly edges: readonly unknown[] }, inputs: number): TurnBreaker | undefined {
  if (unit.plugin.contract?.agent === undefined) return undefined;
  const fields = outputs.vertices.reduce((sum, vertex) => sum + vertex.fields.length, 0);
  // File submissions are admitted after the turn. Only total calls and repeated refusals can bound it while it runs.
  const { calls, repeatedFailures } = breakerLimitsOf({ kinds: Math.max(1, outputs.vertices.length), relations: outputs.edges.length, fields, inputs });
  return new TurnBreaker({ calls, repeatedFailures });
}

/** The agent units this run's plan names: one per kind each plugin that declares an agent fills. */
function plannedAgentUnits(wiring: PluginTurnWiring): number {
  const plan = declarationsFor(wiring);
  let units = 0;
  for (const [plugin, kinds] of plan.outputs) {
    if (wiring.manifest.plugins?.get(plugin)?.declaration?.agent !== undefined) units += kinds.size;
  }
  return units;
}

/** A metered attempt adopts earlier spend for bounds and publishes only its own turns. */
async function pluginUnitMeter(wiring: PluginTurnWiring, unit: PluginTurnUnit): Promise<AgentMeter | undefined> {
  const usage = wiring.agentUsage;
  if (usage === undefined || wiring.agent === undefined || unit.plugin.contract?.agent === undefined) return undefined;
  const attempt = usage.operationAttempt;
  const write = usage.write;
  if (write === undefined || attempt === undefined) {
    throw new Error(`${wiring.manifest.file}:1: usage publication authority unavailable for ${usage.run}/${unit.id} (${import.meta.path}:454)`);
  }
  const adopted = await readAgentUsageRows(wiring.owner, usage.run, unit.id);
  // A provider report charges the soft pause. Check after saving the report so the pause and any resume see durable spend.
  const pause = wiring.pause;
  const runCap = usage.budget?.limit;
  // One agent unit may not spend the run's whole cap on reading (madarch-hud54): the cap is shared between the agent
  // units the plan names, at most a quarter each, and a plan of one agent unit has nothing to share (review ALX-3632).
  const unitTokenShare = runCap === undefined ? undefined : unitTokenShareOf(runCap, plannedAgentUnits(wiring));
  return new AgentMeter({
    run: usage.run, unit: unit.id, plugin: unit.plugin.id, pluginVersion: unit.lock.version, kind: unit.kind.name,
    ...attempt, adopted,
    ...(unit.plugin.bounds === undefined ? {} : { bounds: unit.plugin.bounds }),
    ...(usage.budget === undefined ? {} : { budget: usage.budget }),
    ...(unitTokenShare === undefined ? {} : { unitTokenShare }),
    ...(pause === undefined ? {} : { onOverrun: async (overrun, afterCancellation) => await pause.overrun(overrun, afterCancellation) }),
    save: write,
    ...(pause === undefined ? {} : { onReportedNewTokens: async (tokens: number) => {
      pause.charge(tokens);
      await pause.checkpoint();
    } }),
  });
}

/**
 * The error one unit that did not extract is ended with: a bound the run declares — the agent's time, the plugin's
 * silence, the run's own time — is a `UnitBoundStop`, so the attempt fails the unit with its reason and spends no retry
 * on the same wall (owner's decision, 2026-11-15). Any other refusal stays a failure another attempt may survive.
 */
function unitStopped(id: string, code: string, message: string): Error {
  const named = `src/fill/plugin-turns.ts:805: the unit ${id} was not extracted (${code}): ${message}`;
  const bound = code === 'agent-timeout' ? 'agent-time' : code === 'heartbeat-missed' ? 'plugin-silence' : code === 'run-timeout' ? 'run-time' : code === 'agent-budget' ? 'tokens' : undefined;
  return bound === undefined ? new Error(named) : new UnitBoundStop(bound, named);
}

/**
 * The task a fill's agent is given (owner's decision, 2026-11-15): the kind it fills, what that kind is, and what each
 * field of its answer means, in English. The separate summary supplies the scoped context, and the session reads
 * source text through the pinned path commands.
 */
type TaskEdge = { readonly kind: string; readonly from: string | readonly string[]; readonly to: string | readonly string[] };
export function agentTaskOf(
  kind: KindDecl, outputs: PluginContractDeclaration, edges: readonly TaskEdge[] = outputs.edges,
  requiredRelations: NonNullable<CatalogueAgentTask['requiredRelations']> = [],
): CatalogueAgentTask {
  const vertex = outputs.vertices.find((held) => held.kind === kind.name);
  return {
    kind: kind.name,
    what: kind.descriptions?.['en'] ?? kind.name,
    ...(kind.binding === undefined ? {} : { guidance: kind.binding.description }),
    key: [...(vertex?.key ?? kind.key ?? [])],
    fields: (vertex?.fields ?? []).map((field) => ({ name: field.name, meaning: field.meaning })),
    // A required parent role is part of the answer, not an optional relation: a vertex without it is refused by the
    // graph writer, so the agent reads the role, the edge, the side it stands on and the kinds the parent may be.
    keyEdges: (vertex?.keyEdges ?? []).map((role) => {
      const edge = edges.find((held) => held.kind === role.edge);
      const parent = role.direction === 'from' ? edge?.to : edge?.from;
      const parentKinds = parent === undefined ? undefined : typeof parent === 'string' ? [parent] : [...parent];
      return { role: role.role, edge: role.edge, side: role.direction, ...(parentKinds === undefined ? {} : { parentKinds }) };
    }),
    relations: outputs.edges.map((edge) => ({ kind: edge.kind, from: edge.from, to: edge.to })),
    ...(requiredRelations.length === 0 ? {} : { requiredRelations }),
  };
}

const runSnapshots = new WeakMap<PluginTurnWiring['snapshots'], {
  readonly runId: string;
  readonly captures: Map<string, Promise<PluginSnapshot>>;
}>();

/**
 * The predecessor snapshots one turn reads, from one snapshot of the run (madarch-khdwz): every scope the turn names is
 * captured in one read, the unfinished read stands in the run's cache before it is awaited, so turns of one run that ask
 * for the same scope share that answer, and a later turn asks the store nothing for a scope an earlier one captured.
 */
export async function captureRunSnapshots(wiring: Pick<PluginTurnWiring, 'owner' | 'snapshots'>, runId: string, scopes: readonly string[]): Promise<ReadonlyMap<string, PluginSnapshot>> {
  let run = runSnapshots.get(wiring.snapshots);
  if (run?.runId !== runId) {
    run = { runId, captures: new Map() };
    runSnapshots.set(wiring.snapshots, run);
  }
  const captures = run.captures;
  const wanted = [...new Set(scopes)];
  const missing = wanted.filter(scope => !captures.has(scope));
  if (missing.length > 0) {
    // The unfinished read is registered before it is awaited (madarch-khdwz review): a turn that asks for the same
    // scope while this one is in flight joins this snapshot instead of opening a second one, so the boundary a later
    // turn reads is the answer this run already gave.
    const pending = successfulPluginSnapshots(wiring.owner, runId, missing);
    for (const scope of missing) {
      captures.set(scope, pending.then(captured => {
        const snapshot = captured.get(scope);
        if (snapshot === undefined) throw new Error(`${import.meta.path}:1: the snapshot read answered no scope ${scope}`);
        return snapshot;
      }, (error: unknown) => {
        // A read that failed is no answer: the failure reaches the callers waiting on it and is not kept for later turns.
        captures.delete(scope);
        throw error;
      }));
    }
  }
  const answers = new Map<string, PluginSnapshot>();
  for (const scope of wanted) answers.set(scope, await captures.get(scope)!);
  return answers;
}

type PinnedFileIndex = ReadonlyMap<string, ReadonlyMap<string, string>>;
const pinnedTrees = new WeakMap<PluginTurnWiring['snapshots'], { readonly signature: string; readonly files: Promise<PinnedFileIndex> }>();

function wholeProductScope(wiring: PluginTurnWiring, kind: string, codeRepositoryCount: number): boolean {
  return wiring.paths === undefined && selectedVertex(wiring, kind) === undefined &&
    (wiring.expectedCodeRepositories === undefined || codeRepositoryCount === wiring.expectedCodeRepositories);
}
const repositoryInventories = new WeakMap<SnapshotSource, Map<string, Promise<Record<string, string>>>>();

/** Pass only the evidence identity already published by this producer's repository turn. */
async function publishedInventories(wiring: PluginTurnWiring, unit: PluginTurnUnit, support: ReadonlyMap<string, readonly string[]>, pins: Awaited<ReturnType<SnapshotSource['pins']>>, runId?: string): Promise<Record<string, string> | undefined> {
  if (support.size === 0 || wiring.sourceUid === undefined) return undefined;
  const { repositories } = resolveFileText(wiring.manifest);
  const [repository] = repositories.size === 1 ? repositories : [];
  const [kind, name] = repository ?? [];
  const source = wiring.sourceUid;
  const declaration = unit.plugin.declaration?.produces.find(output => output.kind === kind);
  const supportKinds = declaration?.support?.vertices.filter(kind => support.has(kind)) ?? [];
  if (kind === undefined || name === undefined || unit.kind.name === kind || supportKinds.length === 0) return undefined;
  const lookup = () => producerRepositoryEvidence(wiring.owner, wiring.contract, source, kind, name, new Map(pins.map(pin => [pin.id, pin.commit])), supportKinds);
  if (runId === undefined) return await lookup();
  let cache = repositoryInventories.get(wiring.snapshots);
  if (cache === undefined) { cache = new Map(); repositoryInventories.set(wiring.snapshots, cache); }
  return await memoize(cache, JSON.stringify([runId, source, kind, supportKinds]), lookup);
}

function pinnedTreeFiles(source: PluginTurnWiring['snapshots'], pins: Awaited<ReturnType<PluginTurnWiring['snapshots']['pins']>>, file: FileTextRole): Promise<PinnedFileIndex> {
  const signature = canonicalJsonDigest([file.exclusions, pins.map(({ id, commit, root }) => ({ id, commit, root }))]);
  const held = pinnedTrees.get(source);
  if (held?.signature === signature) return held.files;
  const files = Promise.all(pins.map(async pin => {
    const tree = await source.open(pin.id);
    return [pin.id, new Map(tree.files().filter(entry => visibleSourcePath(entry.path, file.exclusions)).map(entry => [String(entry.path), entry.id]))] as const;
  })).then(entries => new Map(entries)).catch(error => {
    if (pinnedTrees.get(source)?.signature === signature) pinnedTrees.delete(source);
    throw error;
  });
  pinnedTrees.set(source, { signature, files });
  return files;
}

/**
 * The facts this unit's generation already admitted (madarch-47vw.11), read once from its operation receipts: the unit's
 * outcome states what the graph holds under its identity, so a retry that finds its work recorded reports that work
 * rather than nothing, and a turn that wrote part of an answer before it stopped reports the whole. A wiring with no
 * graph identity keeps this attempt's own count.
 */
async function admittedUnitFacts(wiring: PluginTurnWiring, attempt: number): Promise<number> {
  const unitUid = wiring.operationUnitUid;
  if (unitUid === undefined) return attempt;
  return await readUnitOperationFacts(wiring.owner, unitUid);
}

export async function runPluginTurn(wiring: PluginTurnWiring, id: string, completeOutcome: (outcome: import('./producer-outcomes.js').ProducerOutcomeDraft) => void, progress?: (note: string, fraction?: number) => void, signal?: AbortSignal, graph?: PluginGraphReader, runId?: string, partition?: Partial<KeyPartition> & { readonly plan?: (partitions: readonly KeyPartition[], incomplete: boolean, refine: boolean) => void; readonly refinement?: (partitions: readonly KeyPartition[]) => void }): Promise<void> {
  const { PluginHost, RequestLog: PluginRequestLog } = await import('../plugin/host.js');
  const { RELEASE_CLOSURE_HASHES } = await import('../plugin/release-closures.js');
  const unit = unitOf(wiring, id);
  if (unit.plugin.contract?.agent !== undefined && edgeOnlyOutput(unit) === undefined && !id.includes('#')) {
    const marks = await storedApplicability(wiring.owner,wiring.contract,wiring);
    const mark = marks.find(mark => mark.kind === unit.kind.name && mark.state === 'inapplicable');
    if (mark !== undefined) {
      // The turn finds the kind already marked inapplicable: it searches nothing and states no new mark, so its
      // completion is the absence the kind carries, never the absence of a search it did not make.
      completeOutcome({plugin:unit.plugin.id,kind:unit.kind.name,outcome:'inapplicable',produced:0,end:'inapplicable',problems:0,reason:`Skipped due to a current applicability mark: ${mark.reason}`});
      return;
    }
  }
  const edgeOnly = edgeOnlyOutput(unit) !== undefined;
  const fileText = resolveFileText(wiring.manifest);
  const fileInventory = edgeOnly || unit.plugin.declaration?.produces.some(output => output.edgeOnly?.withKind === unit.kind.name) === true;
  if (wiring.executeOperation !== undefined) await wiring.executeOperation(id,'producer-scope',{kind:unit.kind.name,plugin:unit.plugin.id},async tx => await declareProducerScope(tx,wiring.contract,unit.kind.name,unit.plugin.id));
  // The unit's meter (madarch-stm0.4): the agent part of this plugin hands it each ACP session update, and what it holds
  // is written once the unit ends — a unit with no agent part wrote nothing, and says so by holding no row and no read.
  const meter = await pluginUnitMeter(wiring, unit);
  const pluginFolder = join(wiring.productFolder, unit.plugin.path ?? '');
  const closure = withSpanSync('plugin.closure.verify', {}, () => lockedClosureOf(pluginFolder, unit.lock, wiring.store, import.meta.path));
  const requests: RequestLog | undefined = wiring.debug === true ? new PluginRequestLog() : undefined;
  let agentReport: PluginAgentReport | undefined;
  const declarationPlan = declarationsFor(wiring);
  const allowedFields = declarationPlan.outputs.get(unit.plugin.id)?.get(unit.kind.name) ?? [];
  const explicitPairs = unit.plugin.declaration?.produces.flatMap(output =>
    (output.edgeOnly?.pairs ?? []).map(pair => ({ ...pair, owner: output.kind }))) ?? [];
  const outputOrder = outputKindsOf(wiring.manifest, unit.plugin).map((kind) => kind.name)
    .filter(kind => !unit.plugin.declaration?.produces.some(output => output.kind === kind && output.edgeOnly !== undefined));
  // The product's declared key-edge roles, by kind: a fact may reach a parent kind the unit does not output, and the
  // plugin prunes a role the product's declaration does not hold (0039, item 2) from facts it returns.
  const declaredKeyEdges = Object.fromEntries(wiring.contract.vertex.map(vertex => [vertex.name, (vertex.keyEdges ?? []).map(edge => edge.role)]));
  const support = declaredSupport(wiring, unit);
  const supportOutputs = support.vertices;
  // An approved plugin closure can publish the pin from its repository turn by declaring the edge there as support.
  // Earlier closures publish it from the commit turn and keep the default ownership order.
  const repositoryRole = wiring.manifest.semanticBindings?.get('repository');
  const commitRole = wiring.manifest.semanticBindings?.get('commit');
  const pinRole = repositoryRole?.edges?.asIs;
  const repositoryWritesPin = pinRole !== undefined && unit.plugin.declaration?.produces.some(output =>
    output.kind === repositoryRole?.kind && output.support?.edges.includes(pinRole.kind));
  const pinOwner = (kind: string, from: string, to: string): string | undefined => {
    if (repositoryRole === undefined || commitRole === undefined || pinRole === undefined || kind !== pinRole.kind) return undefined;
    // The binding's direction says which end of the edge the repository is: `from` in the catalogue's own declaration.
    const [repositoryEnd, commitEnd] = pinRole.direction === 'to' ? [to, from] : [from, to];
    if (repositoryEnd !== repositoryRole.kind || commitEnd !== commitRole.kind) return undefined;
    return repositoryWritesPin && outputOrder.includes(repositoryRole.kind) ? repositoryRole.kind : undefined;
  };
  // An edge is published in the turn of the later of its ends' kinds; an edge between two kinds the plugin reads rather
  // than produces — a file imports a file — belongs to the plugin's last output turn, the turn in which it reads them.
  // The plugin's reads, not the catalogue's derives-from, is what makes a file the source of such an edge.
  const edgeOwner = (kind: string, from: string, to: string): string | undefined =>
    explicitPairs.find(pair => pair.kind === kind && pair.from === from && pair.to === to)?.owner ??
    pinOwner(kind, from, to) ??
    outputOrder.filter((kind) => kind === from || kind === to).at(-1) ?? outputOrder.at(-1);
  // Only the edge kinds the product's own catalogue declares reach the unit: a plugin's contract is wider than any one
  // product's declaration, and an edge the product does not hold has no table to be written to or read from.
  const declaredEdges = new Map(wiring.contract.edge.map((edge) => [edge.name, edge]));
  const endpointListed = (declared: string | readonly string[] | undefined, candidate: string): boolean =>
    declared === undefined
      ? true
      : typeof declared === 'string'
        ? declared === 'any' || declared === candidate
        : declared.includes('any') || declared.includes(candidate);
  const edgeOutputs = (unit.plugin.contract?.edges ?? []).flatMap((edge) => {
    const declared = declaredEdges.get(edge.kind);
    if (declared === undefined) return [];
    const fromKinds = (typeof edge.from === 'string' ? [edge.from] : edge.from).filter((kind) => endpointListed(declared.from, kind));
    const toKinds = (typeof edge.to === 'string' ? [edge.to] : edge.to).filter((kind) => endpointListed(declared.to, kind));
    return fromKinds.flatMap((from) => toKinds.filter((to) => support.edges.has(edge.kind) || edgeOwner(edge.kind, from, to) === unit.kind.name)
      .map((to) => ({ kind: edge.kind, from, to })));
  });
  const exclude = exclusionsOf(unit.kind, edgeOutputs, wiring.manifest);
  const ownedEdges: OwnedEdgePair[] = edgeOutputs.filter(edge => edgeOwner(edge.kind, edge.from, edge.to) === unit.kind.name &&
    (!support.edges.has(edge.kind) || unit.plugin.declaration?.produces.some(output => output.kind === unit.kind.name && output.support?.edges?.includes(edge.kind))))
    .map(edge => explicitPairs.find(pair => pair.kind === edge.kind && pair.from === edge.from && pair.to === edge.to) ?? edge);
  const anchor = (edge: { readonly kind: string; readonly from: import('../plugin/protocol.js').PluginEntityRef; readonly to: import('../plugin/protocol.js').PluginEntityRef }) =>
    reconciliationEndpoint(unit.kind.name, edge.from, edge.to, matchingEdgePair(ownedEdges, edge)?.partitionBy);
  const unitEdges = new Set(edgeOutputs.map((edge) => edge.kind));
  const file = unit.plugin.declarationFile ?? join(wiring.productFolder, unit.plugin.path ?? '', 'plugin.json');
  const location = `${file}:${pluginManifestLine(unit.plugin.declarationText ?? '{}', ['produces'])}`;
  const partitioned = unit.plugin.declaration?.produces.some(output => (output.kind === unit.kind.name || output.kind === '*') && output.partition === 'key');
  const foreignPair = ownedEdges.find(edge => edge.from !== unit.kind.name && edge.to !== unit.kind.name);
  if (partitioned && foreignPair !== undefined) throw new Error(`${location}: partitioned owner ${unit.kind.name} cannot reconcile cross-kind pair ${foreignPair.kind} (${foreignPair.from} -> ${foreignPair.to})`);
  const reads = declarationPlan.readsFor(unit.plugin.id, unit.kind.name);
  const snapshots = new Map<string, PluginSnapshot>();
  const scopeOf = (producer: string, kind: string): string => pluginTurnUnitId(producer, kind, selectedVertex(wiring, kind));
  // What this turn reads is planned before the first capture, so every scope it names is one snapshot of the run
  // (madarch-khdwz), instead of one snapshot per distinct scope.
  const captures: string[] = [];
  const versioned: { readonly kind: string; readonly scope: string; readonly standing: boolean }[] = [];
  for (const read of reads) if (typeof read !== 'string' && 'version' in read) {
    if (runId === undefined) throw new Error(`${location}: output ${unit.kind.name} requires current-run identity to capture earlier snapshot ${read.kind} from ${read.producer}`);
    const predecessors = declarationPlan.unitPredecessors(unit.plugin.id, unit.kind.name);
    const predecessor = predecessors.find(({ plugin, kind }) => plugin === read.producer && kind === read.kind)
      ?? predecessors.find(({ plugin, kind }) =>
        plugin === read.producer && wiring.manifest.plugins?.get(plugin)?.declaration?.produces
          .some(output => output.kind === kind && output.support?.vertices.includes(read.kind)));
    if (predecessor === undefined) throw new Error(`${location}: output ${unit.kind.name} has no predecessor for earlier snapshot ${read.kind} from ${read.producer}`);
    const immutable = wiring.contract.vertex.find(vertex => vertex.name === read.kind)?.evidence?.immutable === true;
    const scope = scopeOf(predecessor.plugin, predecessor.kind);
    captures.push(scope);
    versioned.push({ kind: read.kind, scope, standing: fileInventory && (read.kind === fileText.kind || immutable) });
  }
  // A read whose own snapshot stands answers no field of its own: its fields are the snapshot it named.
  const standingKinds = new Set(versioned.filter(capture => capture.standing).map(capture => capture.kind));
  const fieldCaptures: { readonly field: string; readonly scope: string }[] = [];
  if (runId !== undefined) for (const declaredRead of reads) {
    if (typeof declaredRead !== 'string' && 'version' in declaredRead) continue;
    const read = typeof declaredRead === 'string' ? declaredRead : declaredRead.kind;
    if (standingKinds.has(read)) continue;
    for (const field of wiring.manifest.kinds.get(read)?.fields ?? []) {
      const producer = declarationPlan.lastProducer(read, field.name);
      // A unit that reads its own kind reads what stands before its turn: its own generation is not a snapshot yet.
      if (producer === undefined || (producer === unit.plugin.id && read === unit.kind.name)) continue;
      const scope = scopeOf(producer, read);
      captures.push(scope);
      fieldCaptures.push({ field: `${read}.${field.name}`, scope });
    }
  }
  if (runId !== undefined && captures.length > 0) {
    const captured = await captureRunSnapshots(wiring, runId, captures);
    for (const { kind, scope, standing } of versioned) {
      const snapshot = captured.get(scope)!;
      snapshots.set(kind, standing ? { ...snapshot, standing: true } : snapshot);
    }
    // Reconciliation publishes changes. Ordinary reads need all facts standing at the producer's boundary.
    for (const { field, scope } of fieldCaptures) snapshots.set(field, { ...captured.get(scope)!, standing: true });
  }
  // File enumeration uses the boundary of the ordinary blob read unless an earlier read named its own snapshot.
  const blobSnapshot = snapshots.get(`${fileText.kind}.${fileText.blob}`);
  if (blobSnapshot !== undefined && !snapshots.has(fileText.kind)) snapshots.set(fileText.kind, blobSnapshot);
  const companion = edgeOnlyOutput(unit)?.withKind;
  const patterns = companion === undefined ? unit.patterns : [...new Set(wiring.manifest.kinds.get(companion)?.terms ?? [])];
  const companionSelection = companion === undefined ? undefined : selectedVertex(wiring, companion);
  const selectedEdge = (edge: { readonly from: import('../plugin/protocol.js').PluginEntityRef; readonly to: import('../plugin/protocol.js').PluginEntityRef }): boolean =>
    companionSelection === undefined || [edge.from, edge.to].some(end => entityIdOf(wiring, end.kind, end.key) === companionSelection);
  const edgeRange = partition?.edgeRange;
  const insideEdgeRange = (edge: Pick<PluginEdgeResult, 'discriminator' | 'from' | 'to'>): boolean =>
    edgeRange === undefined || edgeInPartitionRange(edgeRange, edge);
  const fileSnapshots = new Set([fileText.kind, ...(wiring.manifest.kinds.get(fileText.kind)?.fields ?? []).map(field => `${fileText.kind}.${field.name}`)]);
  const incompleteFiles = [...snapshots].some(([field, snapshot]) =>
    fileSnapshots.has(field) && (snapshot.end === 'partial' || (snapshot.problems ?? 0) > 0));
  const vertexSelection = selectedVertex(wiring, unit.kind.name);
  const partitionKeys = partition?.keys === undefined ? undefined : new Set(partition.keys.map(canonicalKey));
  const only = selectedVertex(wiring, unit.kind.name);
  const currentPins = await withSpan('plugin.reconciliation-pins', {}, async () => await wiring.snapshots.pins());
  // The code a plugin turn reads is the product's linked repositories, and never the product's own checkout (ALX-1937):
  // that checkout is pinned to read the manifests, so it reaches no plugin and no agent as source code. A folder that is
  // no product is pinned as `code` (`fillFolderIdentity`), so a plain repository still reads its own tree here.
  const codePins = currentPins.filter((pin) => pin.form !== 'product');
  const wholeProduct = partition?.keys === undefined && !incompleteFiles && wholeProductScope(wiring, companion ?? unit.kind.name, codePins.length);
  const baseGraph = graph ?? pluginGraphAnswerer(wiring);
  // A file publication records a delta. The standing snapshot supplies unchanged files too, while the pinned tree
  // excludes historical identities that Git still holds and files whose disk retirements are waiting at the barrier.
  const pinnedFiles = snapshots.get(fileText.kind)?.standing === true
    ? await pinnedTreeFiles(wiring.snapshots, codePins, fileText)
    : undefined;
  const pinnedFile = async (key: import('../plugin/protocol.js').PluginKeyValues, keyEdges: Parameters<GraphAnswerer['value']>[3], snapshot: Parameters<GraphAnswerer['value']>[4]) => {
    const repository = fileRepositoryOf(fileText, keyEdges ?? {});
    if (repository === undefined) return undefined;
    const path = key[fileText.path] ?? await baseGraph.value(fileText.kind, key, fileText.path, keyEdges, snapshot);
    return typeof path === 'string' ? pinnedFiles?.get(repository)?.get(path) : undefined;
  };
  const isPinnedFileValue = async ([kind, key, field, keyEdges, snapshot]: Parameters<GraphAnswerer['value']>, value: unknown): Promise<boolean> => {
    if (pinnedFiles === undefined || kind !== fileText.kind) return true;
    const blob = await pinnedFile(key, keyEdges, snapshot);
    return blob !== undefined && (field !== fileText.blob || blob === value);
  };
  let priorFactCount = 0;
  const reconciliationGraph: GraphAnswerer = {
    ...baseGraph,
    ...(pinnedFiles === undefined ? {} : {
      files: async (...args: Parameters<GraphAnswerer['files']>) => {
        const files = await baseGraph.files(...args);
        const filtered: typeof files[number][] = [];
        for (const file of files) if (await pinnedFile(file.key, file.keyEdges, args[1]) !== undefined) filtered.push(file);
        return filtered;
      },
      value: async (...args: Parameters<GraphAnswerer['value']>) => {
        const value = await baseGraph.value(...args);
        return await isPinnedFileValue(args, value) ? value : null;
      },
    }),
    ownFacts: async (query) => {
      if (query.scope.commit !== undefined && query.scope.repository === undefined) throw new Error(`${location}: reconciliation commit scope requires its repository`);
      if (query.unitId !== id) throw new Error(`${location}: reconciliation names another unit`);
      if ((query.scope.repository !== undefined || query.scope.commit !== undefined) && !currentPins.some((pin) => (query.scope.repository === undefined || pin.id === query.scope.repository) && (query.scope.commit === undefined || pin.commit === query.scope.commit))) throw new Error(`${location}: reconciliation scope is not a current repository revision`);
      // Prior output is reconciliation state, never a dependency on this turn's own publication.
      const facts = await producerOwnFacts(wiring, query, { kind: unit.kind.name, ownedEdges, edgeOnly, supportKeys: support.ownKindSupport,
        ...(partition?.keys === undefined ? {} : { keys: partition.keys }),
        ...(edgeRange === undefined ? {} : { edgeRange }),
        ...(wiring.paths === undefined ? {} : { paths: wiring.paths }),
      });
      const inScope = (ref: import('../plugin/protocol.js').PluginEntityRef, evidence?: import('../plugin/protocol.js').PluginEvidence, supportKey = false): boolean => {
        if (query.scope.repository !== undefined && query.scope.parent === undefined) throw new Error(`${location}: repository reconciliation requires an explicit parent identity`);
        const underParent = (reference: import('../plugin/protocol.js').PluginEntityRef): boolean => canonicalEntity(reference) === canonicalEntity(query.scope.parent!) || Object.values(reference.keyEdges ?? {}).some(underParent);
        if (query.scope.parent !== undefined && !underParent(ref)) return false;
        if (partitionKeys !== undefined && !supportKey && !partitionKeys.has(canonicalKey(ref.key))) return false;
        const path = evidence?.path ?? ref.key['path'];
        if (wiring.paths !== undefined && (typeof path !== 'string' || !wiring.paths.some((prefix) => path === prefix || path.startsWith(prefix.endsWith('/') ? prefix : `${prefix}/`)))) return false;
        if (only !== undefined && entityIdOf(wiring, ref.kind, ref.key) !== only) return false;
        return true;
      };
      const edges = facts.edges.filter((edge) => matchingEdgePair(ownedEdges, edge) !== undefined && selectedEdge(edge) && inScope(anchor(edge), edgeOnly ? undefined : edge.evidence));
      const supportKeys = new Set<string>();
      if (support.ownKindSupport && partitionKeys !== undefined) {
        const selectedVertices = facts.vertices.filter(vertex => inScope(vertex, vertex.evidence));
        for (const fact of [...selectedVertices, ...edges]) {
          if (fact.evidence?.target.kind === unit.kind.name) supportKeys.add(canonicalEntity(fact.evidence.target));
        }
        for (const edge of edges) {
          if (edge.from.kind === unit.kind.name && edge.to.kind === unit.kind.name && partitionKeys.has(canonicalKey(edge.from.key))) supportKeys.add(canonicalEntity(edge.to));
        }
      }
      const scopedVertices = facts.vertices.filter((vertex) => inScope(vertex, vertex.evidence, vertex.kind === unit.kind.name && supportKeys.has(canonicalEntity(vertex))));
      const supportBinding = wiring.manifest.semanticBindings?.get('evidence-support');
      const aboutBinding = supportBinding?.edges?.['about'];
      const immutableTargets = new Set(wiring.contract.vertex.filter(kind => kind.evidence?.immutable === true).map(kind => kind.name));
      const inOwnEdges = new Set<string>();
      if (aboutBinding !== undefined) {
        for (const edge of edges) {
          if (edge.kind !== aboutBinding.kind) continue;
          const holder = aboutBinding.direction === 'from' ? edge.from : edge.to;
          const sourceEnd = aboutBinding.direction === 'from' ? edge.to : edge.from;
          inOwnEdges.add(`${canonicalEntity(holder)}::${canonicalEntity(sourceEnd)}`);
        }
      }
      const externalTargets = new Map<string, { readonly target: import('../plugin/protocol.js').PluginEntityRef; readonly source?: import('../plugin/protocol.js').PluginEntityRef }>();
      if (aboutBinding !== undefined && immutableTargets.size > 0) {
        for (const fact of [...scopedVertices, ...edges]) {
          const target = fact.evidence?.target;
          if (target === undefined || !immutableTargets.has(target.kind)) continue;
          const source = fact.evidence?.source;
          const targetRef: import('../plugin/protocol.js').PluginEntityRef = {
            kind: target.kind, key: target.key, ...(target.keyEdges === undefined ? {} : { keyEdges: target.keyEdges }),
          };
          const sourceRef: import('../plugin/protocol.js').PluginEntityRef | undefined = source === undefined ? undefined : {
            kind: source.kind, key: source.key, ...(source.keyEdges === undefined ? {} : { keyEdges: source.keyEdges }),
          };
          const idKey = sourceRef === undefined ? canonicalEntity(target) : `${canonicalEntity(target)}::${canonicalEntity(sourceRef)}`;
          if (!inOwnEdges.has(idKey) && !externalTargets.has(idKey)) {
            externalTargets.set(idKey, { target: targetRef, ...(sourceRef === undefined ? {} : { source: sourceRef }) });
          }
        }
      }
      const withdrawnEvidenceTargets = externalTargets.size === 0 ? [] : await unsupportedEvidenceTargets(
        wiring.owner, wiring.contract, wiring.manifest.semanticBindings, [...externalTargets.values()],
      );
      const scoped = {
        vertices: scopedVertices,
        edges,
        // Every subject the read covered keeps its stream position, whether the fact stands or was retracted, and the
        // answer states which subjects those are: the reconcile batch a later read decides claims absence only for them
        // (0039 item 24). Support vertices of other kinds are never covered by this answer, so a batch claims nothing
        // about them.
        revisions: edgeOnly ? facts.revisions.filter(({ subject }) =>
          subject.sort === 'edge' && selectedEdge(subject) && inScope(anchor(subject))) : facts.revisions,
        coverage: facts.coverage,
        ...(withdrawnEvidenceTargets.length === 0 ? {} : { withdrawnEvidenceTargets }),
        ...(supportBinding !== undefined && aboutBinding !== undefined ? { evidenceSupport: { kind: supportBinding.kind, edgeKind: aboutBinding.kind, direction: aboutBinding.direction } } : {}),
      };
      priorFactCount = scoped.vertices.length + scoped.edges.length;
      return scoped;
    },
  };
  const invocationScope = {
    location, plugin: unit.plugin.id, output: unit.kind.name, fields: allowedFields, reads, supportOutputs, edgeOnly,
    fileKind: fileText.kind, edges: [...unitEdges], snapshots,
  };
  const access = pluginInvocationAccess(reconciliationGraph, invocationScope);
  const outputs = {
    vertices: (unit.plugin.contract?.vertices ?? []).filter((vertex) => (!edgeOnly && vertex.kind === unit.kind.name) || supportOutputs.has(vertex.kind)).map(({ keyEdges, ...vertex }) => ({ ...vertex, ...(keyEdges === undefined ? {} : { keyEdges: keyEdges.map(edge => ({ ...edge })) }), key: [...vertex.key], fields: vertex.fields.filter((field) => vertex.key.includes(field.name) || (supportOutputs.get(vertex.kind) ?? allowedFields).includes(field.name)).map((field) => {
      return { ...field };
    }) })),
    // Both ends must exist at publication: the later producer turn owns the edge, or the sole agent end does.
    edges: (unit.plugin.contract?.edges ?? []).filter((edge) => unitEdges.has(edge.kind)).map((edge) => ({ ...edge, from: typeof edge.from === 'string' ? edge.from : [...edge.from], to: typeof edge.to === 'string' ? edge.to : [...edge.to], fields: edge.fields.map((field) => ({ ...field })) })),
  };
  // The turn's hard breaker stands before its tool boundary: the graph server and the bridge both count through it.
  const breaker = pluginUnitBreaker(unit, outputs, reads.length);
  const workRoot = withSpanSync('plugin.workspace', {}, () => mkdtempSync(join(tmpdir(), 'madarch-plugin-turn-')));
  let preparedInputs: ReturnType<typeof prepareRepositoryInputs> | undefined;
  const prepareInputs = () => preparedInputs ??= withSpan('plugin.repositories', {}, async () =>
    await (wiring.prepareRepositoryInputs ?? prepareRepositoryInputs)(codePins, workRoot, { ...(wiring.unconfined === true ? { unconfined: true } : {}) }));
  const repositoryInputs = await (async () => {
    try {
      return pluginRightsOf(closure).filesystem === true
        ? await prepareInputs()
        : { filesystemInputs: [], repositories: codePins.map((pin) => ({ repository: pin.id, commit: pin.commit })) };
    } catch (error) {
      withSpanSync('plugin.cleanup', {}, () => rmSync(workRoot, { recursive: true, force: true }));
      throw error;
    }
  })();
  /**
   * The turn the breaker cuts the moment it trips: the graph server answers the agent's tool call, so the stop is known
   * here before the adapter streams another event — waiting for that event or the turn's own timeout would leave the
   * agent running under a bound it already crossed (review ALX-2214). The session is opened after this wiring, so the
   * cancel is taken from a holder the open fills in.
   */
  const onTrip = (): void => { if (submission === undefined) void liveSession?.cancel(); else host.cutAgentTurn(); };
  let liveSession: import('../plugin/host.js').PluginSession | undefined;
  // The agent's session is given madarch's own graph server (owner's decision, 2026-11-15): the agent reads what it
  // needs of the same graph the fill writes, and the task names only the kind it fills.
  // A file's text reaches the agent through the same pinned blobs the page reads (decision 0037, ALX-2178 section 1):
  // the repositories this run pinned, never a working copy, and never the product's own checkout (ALX-1937).
  const agentReads = wiring.agent === undefined || unit.plugin.contract?.agent === undefined ? undefined : agentSourceReads(codePins, wiring.manifest);
  // How long this plugin's agent unit may run: the product's own minutes, or the host's thirty (owner's decision,
  // 2026-11-15 — the run's token cap is the other bound, and the host's minute-a-unit would stop every agent).
  const agentMinutes = unit.plugin.bounds?.minutes;
  let asserted = 0;
  let retired = 0;
  /**
   * Which retirements this attempt answered `deferred`: the receipt key and the group key, as the writer recorded them.
   * The unit's completion confirms only these, so a receipt an earlier failed attempt of the same generation wrote is
   * never made valid by a later attempt that published.
   */
  const deferredAnswers = new Set<string>();
  /**
   * The code of a refusal this turn's own declaration made of the plugin's answer: the plugin reports the refusal back
   * flattened as `extract-failed`, and this is what the declaration refused, so the turn can fail the unit at once
   * instead of spending a retry on the same wall (ALX-3123).
   */
  let contractRefusal: string | undefined;
  /** One operation's body, validated by the same checks the immediate and the final variant share. */
  type CheckedOperation = Extract<ReturnType<typeof validateUnitResult>, { ok: true }>['unit'];
  const checkOperation = (unitId: string, contractVersion: string | undefined, operation: import('../plugin/protocol.js').PluginFactsOperation, record = true): { unit: CheckedOperation } => {
    if (unitId !== id) throw new ContractRefusal('write-scope', `${location}: operation names another unit`);
    if (contractVersion !== undefined && contractVersion !== graphContractVersion(wiring.contract)) throw new ContractRefusal('write-scope', `${location}: CONTRACT_VERSION_MISMATCH`);
    const checked = validateUnitResult(outputs, { unitId, ...operation, edges: [...(operation.edges ?? []), ...(operation.edgeRemovals ?? [])], end: { state: 'complete' } });
    if (!checked.ok) {
      const refusal = isContractRefusal(checked.refusal.code)
        ? new ContractRefusal(checked.refusal.code, `${location}: ${checked.refusal.where}: ${checked.refusal.message}`)
        : new Error(`${location}: ${checked.refusal.where}: ${checked.refusal.message}`);
      // A refusal the agent's own submission met is the agent's to answer, never the turn's wall: only an operation the
      // plugin applied is recorded here.
      if (record && refusal instanceof ContractRefusal) contractRefusal ??= checked.refusal.code;
      throw refusal;
    }
    (record ? access : pluginInvocationAccess(reconciliationGraph, invocationScope)).assertWrites(checked.unit);
    for (const fact of [...checked.unit.vertices, ...checked.unit.edges, ...(operation.removals ?? []), ...(edgeOnly ? operation.edgeRemovals ?? [] : [])]) {
      const path = edgeOnly && 'from' in fact ? anchor(fact).key['path']
        : ('evidence' in fact ? fact.evidence?.path : undefined) ?? ('key' in fact ? fact.key['path'] : undefined);
      if (wiring.paths !== undefined && (typeof path !== 'string' || !wiring.paths.some(prefix => path === prefix || path.startsWith(prefix.endsWith('/') ? prefix : `${prefix}/`)))) throw new ContractRefusal('write-scope', `${location}: operation writes outside selected paths`);
    }
    const selected = selectedVertex(wiring, unit.kind.name);
    if (selected !== undefined && [...checked.unit.vertices, ...checked.unit.removals].some(vertex => !supportOutputs.has(vertex.kind) && entityIdOf(wiring, vertex.kind, vertex.key) !== selected)) throw new ContractRefusal('write-scope', `${location}: operation writes outside selected entity ${selected}`);
    const keys = partitionKeys;
    if (keys !== undefined) {
      // Immutable own-kind support may repeat the same source's values across partitions without changing them.
      for (const vertex of checked.unit.vertices) if (!supportOutputs.has(vertex.kind) && !keys.has(canonicalKey(vertex.key))) {
        const connectedSupport = support.ownKindSupport && vertex.kind === unit.kind.name && checked.unit.edges.some(edge => edge.from.kind === unit.kind.name && edge.to.kind === unit.kind.name && keys.has(canonicalKey(edge.from.key)) && canonicalEntity(edge.to) === canonicalEntity(vertex));
        if (!connectedSupport) throw new ContractRefusal('write-scope', `${location}: operation writes outside selected partition keys`);
      }
      for (const vertex of checked.unit.removals) if (!supportOutputs.has(vertex.kind) && !keys.has(canonicalKey(vertex.key))) throw new ContractRefusal('write-scope', `${location}: operation writes outside selected partition keys`);
      for (const edge of checked.unit.edges) if (!supportOutputs.has(edge.from.kind) && !supportOutputs.has(edge.to.kind) && !keys.has(canonicalKey(anchor(edge).key))) throw new ContractRefusal('write-scope', `${location}: edge writes outside selected partition keys`);
    }
    for (const edge of checked.unit.edges) {
      if (matchingEdgePair(edgeOutputs, edge) === undefined || !selectedEdge(edge)) throw new ContractRefusal('write-scope', `${location}: write of unselected edge endpoints ${edge.kind}`);
      if (!insideEdgeRange(edge)) throw new ContractRefusal('write-scope', `${location}: edge writes outside selected partition range`);
    }
    return checked as { unit: CheckedOperation };
  };
  /**
   * The producer one recorded operation was admitted under: its plugin, its version and the fields its plan selected.
   * The initial apply records it with the final batch, so a replay translates the recorded body by the same rules this
   * turn used, never by a second interpreter of its own (ALX-2107).
   */
  const recordedSource: RecordedOperationSource = {
    plugin: unit.plugin.id, version: unit.lock.version, fields: [...allowedFields],
    ...(supportOutputs.size === 0 ? {} : { support: Object.fromEntries([...supportOutputs].map(([kind, fields]) => [kind, [...fields]])) }),
  };
  /** One operation's drafts, as the one writer admits them. */
  const draftsOf = (checked: { unit: CheckedOperation }, operation: import('../plugin/protocol.js').PluginFactsOperation): ReturnType<typeof recordedOperationDrafts> => recordedOperationDrafts({
    vertices: [...checked.unit.vertices], edges: operation.edges, removals: operation.removals, edgeRemovals: operation.edgeRemovals,
  }, recordedSource);
  const applyFacts = async (tx: import('../history-types.js').OuterTransaction, checked: { unit: CheckedOperation }, operation: import('../plugin/protocol.js').PluginFactsOperation): Promise<number> => await applyPluginFacts(tx, wiring.contract, draftsOf(checked, operation), 1, { author: `${unit.plugin.id}@${unit.lock.version}` });
  /** The subjects one group's drafts name, the retirements only where the caller asks for them. */
  const subjectsOf = (drafts: ReturnType<typeof draftsOf>, retractions: boolean): WriteSubject[] => [
    ...drafts.vertices.map(vertex => ({ sort: 'vertex' as const, kind: vertex.kind, key: vertex.key, ...(vertex.keyEdges === undefined ? {} : { keyEdges: vertex.keyEdges }) })),
    ...(drafts.edges ?? []).map(edge => ({ sort: 'edge' as const, kind: edge.kind, from: edge.from, to: edge.to, ...(edge.discriminator === undefined ? {} : { discriminator: edge.discriminator }) })),
    ...(retractions ? drafts.edgeRemovals ?? [] : []).map(removal => ({ sort: 'edge' as const, kind: removal.kind, from: removal.from, to: removal.to, ...(removal.discriminator === undefined ? {} : { discriminator: removal.discriminator }) })),
  ];
  /**
   * The subjects one group's drafts write, as their identities name them (ALX-3169): the answer a later group's terms
   * are re-read for. Naming them derives identities and reads nothing.
   */
  const writtenSubjects = async (tx: import('../history-types.js').OuterTransaction, drafts: ReturnType<typeof draftsOf>): Promise<string[]> =>
    await Promise.all(subjectsOf(drafts, true).map(subject => subjectUid(tx, wiring.contract, subject, 1)));
  /**
   * The uids of the vertices and edges one group writes, in the order the answer names them (ALX-3329): a receipt states
   * the canonical identity of every row it accepted, so the agent names the subject again without a second read.
   */
  const writtenFactUids = async (tx: import('../history-types.js').OuterTransaction, drafts: ReturnType<typeof draftsOf>): Promise<string[]> =>
    await Promise.all(subjectsOf(drafts, false).map(subject => subjectUid(tx, wiring.contract, subject, 1)));
  /** What one admitted operation stated: the counters its answer reports. */
  const countWrites = (checked: { unit: CheckedOperation }, operation: import('../plugin/protocol.js').PluginFactsOperation): void => {
    const edgeRemovals = operation.edgeRemovals?.length ?? 0;
    asserted += checked.unit.vertices.length + checked.unit.edges.length - edgeRemovals;
    retired += checked.unit.removals.length + edgeRemovals;
  };
  // The agent's one way of stating facts and how its unit ended (ALX-2178, PR 1, sections 3 and 4): every batch is
  // validated by the same interpreter every write goes through and committed by the one writer under this unit's run and
  // lease, so the answer the agent reads is written only after the graph holds what it names.
  const targets = agentCommandTargets(wiring.owner, wiring.productFolder, codePins, wiring.paths, agentReads?.readText);
  const agentKeyEdges = new Set(wiring.contract.vertex.flatMap(vertex => (vertex.keyEdges ?? []).map(role => role.edge)));
  const submissionOptions = {
        durableBatches: true,
        ...(wiring.operationUnitUid === undefined ? {} : {
          loadReceipts: () => readUnitSubmissionReceipts(wiring.owner, wiring.operationUnitUid!),
        }),
        unitId: id,
        outputs,
        evidenceContracts: wiring.contract.vertex,
        evidenceHint: 'Copy evidenceBase from madarch cat --json and add lineStart and lineEnd for the pinned range.',
        ...(incompleteFiles ? { incompleteCoverage: 'The file producer reported incomplete source coverage.' } : {}),
        validateRow: operation => {
          if (operation.edges?.some(edge => agentKeyEdges.has(edge.kind)) === true) {
            throw new SubmissionRefused('Use the entity keyEdges for this identity relation.');
          }
          try {
            checkOperation(id, undefined, operation, false);
          } catch (error) {
            if (!(error instanceof Error)) throw error;
            throw new SubmissionRefused(error.message.replace(location + ': ', ''));
          }
        },
        isToolAuthorityRevoked: () => signal?.aborted === true || breaker?.stop() !== undefined,
        readValue: async (kind, key, field, keyEdges) => {
          const [answer] = await pluginGraphValues(wiring.owner, wiring.contract, kind, field, [{ key, ...(keyEdges === undefined ? {} : { keyEdges }) }]);
          return answer?.ok === true ? answer.value : null;
        },
  } satisfies Omit<AgentSubmissionHost, 'commit'>;
  let submission = wiring.agent === undefined || unit.plugin.contract?.agent === undefined
    ? undefined
    : createAgentSubmission({
        ...submissionOptions,
        commit: async () => { throw new Error(`${location}: submission requires the immediate operation transaction`); },
      });

  class InvalidSubmission extends Error {
    constructor(readonly response: Awaited<ReturnType<NonNullable<typeof submission>['submit']>>) { super('Invalid submission'); }
  }

  let latestConfirmation = 0;
  type SubmissionCommit = Awaited<ReturnType<AgentSubmissionHost['commit']>>;
  async function submitBatch(input: unknown, requiredRelations?: readonly (readonly unknown[])[]) {
    const execute = wiring.executeOperation;
    if (execute === undefined) throw new Error(`${location}: immediate operation authority is unavailable`);
    const body = { submission: input, ...(requiredRelations === undefined ? {} : { requiredRelations }) };
    const receipt = `submit-${canonicalJsonDigest(body)}`;
    let staged: typeof submission;
    const writes: { checked: { unit: CheckedOperation }; operation: import('../plugin/protocol.js').PluginFactsOperation }[] = [];
    try {
      const saved = await execute(id, receipt, body, async (tx, context) => {
        let result: (SubmissionCommit & { acceptedFacts: number }) | undefined;
        const existingRows = new Map<NonNullable<PluginFactsOperation['vertices']>[number] | NonNullable<PluginFactsOperation['edges']>[number], string | SubmissionRefused>();
        staged = createAgentSubmission({
          ...submissionOptions,
          loadReceipts: () => readUnitSubmissionReceiptsIn(tx, context.unitUid),
          verifyEvidenceLocator: evidence => agentGraph?.reads.verifiesCitation(evidence, tx) ?? Promise.resolve(false),
          readValue: async (kind, key, field, keyEdges) => {
            const [answer] = await pluginGraphValuesIn(tx, wiring.contract, kind, field, [{ key, ...(keyEdges === undefined ? {} : { keyEdges }) }]);
            return answer?.ok === true ? answer.value : null;
          },
          async prepareGraphRows(operation) {
            const rows = [...(operation.vertices ?? []).map(row => ({ row, facts: { vertices: [row] } })),
              ...(operation.edges ?? []).map(row => ({ row, facts: { edges: [row] } }))];
            const candidates = [];
            for (const { row, facts } of rows) {
              try {
                submissionOptions.validateRow(facts);
                const drafts = draftsOf(checkOperation(id, undefined, facts, false), facts);
                const subject = subjectsOf(drafts, false)[0];
                const draft = drafts.vertices[0] ?? drafts.edges?.[0];
                if (subject === undefined || draft === undefined) continue;
                const uid = await subjectUid(tx, wiring.contract, subject);
                const fields = subject.sort === 'vertex'
                  ? (drafts.vertices[0]?.selectedFields ?? []).filter(field => !Object.hasOwn(subject.key, field))
                  : wiring.contract.edge.find(kind => kind.name === subject.kind)?.fields.map(field => field.name) ?? [];
                const values = Object.fromEntries(Object.entries(draft.values ?? {}).filter(([field]) =>
                  subject.sort !== 'vertex' || !Object.hasOwn(subject.key, field)));
                candidates.push({ row, subject, uid, fields, values });
              } catch (error) {
                const refusal = error instanceof SubmissionRefused ? error : writerRefusalOf(error);
                if (refusal === undefined) throw error;
                existingRows.set(row, refusal);
              }
            }
            if (candidates.length === 0) return;
            const groups = new Map<string, { request: AssertionRecordRequest; fields: Set<string>; uids: Set<string> }>();
            for (const { subject, uid, fields } of candidates) {
              const key = JSON.stringify([subject.sort, subject.kind]);
              let group = groups.get(key);
              if (group === undefined) {
                group = { request: { sort: subject.sort, kind: subject.kind, fields: [] }, fields: new Set(), uids: new Set() };
                groups.set(key, group);
              }
              group.uids.add(uid);
              for (const field of fields) group.fields.add(field);
            }
            const selection = { contract: wiring.contract, currentValues: true, currentStatement: true, includeEvidence: false } as const;
            const existing = await readKindsAssertions(tx, [...groups.values()].map(({ request, fields, uids }) => ({
              ...request, fields: [...fields], subjectUids: [...uids],
            })), selection);
            const byUid = new Map(existing.flat().map(record => [record.uid, record]));
            const revisions = new Map<typeof rows[number]['row'], { unit: string; operation: string }[]>();
            for (const { row, uid, fields, values } of candidates) {
              const stored = byUid.get(uid);
              if (stored === undefined) continue;
              const held = Object.fromEntries(fields.filter(field => Object.hasOwn(stored.values, field)).map(field => [field, stored.values[field]]));
              if (canonicalJson(held) === canonicalJson(values)) {
                existingRows.set(row, uid);
                continue;
              }
              existingRows.set(row, new SubmissionRefused('The graph already contains a different value for this identity.', 'CONFLICT'));
              if (Object.keys(held).some(field => !Object.hasOwn(values, field))) continue;
              const lineage = stored.selectedAssertions.filter(assertion => assertion.property === '$exists' ||
                (Object.hasOwn(held, assertion.property) && canonicalJson(held[assertion.property]) !== canonicalJson(values[assertion.property])));
              if (lineage.every(assertion => assertion.source === context.binding.sourceUid && assertion.unit !== null &&
                  assertion.unit !== context.unitUid && assertion.operationUid != null)) {
                revisions.set(row, lineage.map(assertion => ({ unit: assertion.unit!, operation: assertion.operationUid })));
              }
            }
            if (revisions.size > 0) {
              // A later generation can refresh this unit's own receipted assertions. Other writers and
              // conflicting payloads within a generation are still fenced by the current fact and graph checks.
              const lineage = [...revisions.values()].flat();
              const [units] = await readKindsAssertions(tx, [
                { sort: 'vertex', kind: 'system.unit', fields: ['unit_name', 'generation'],
                  subjectUids: [...new Set([context.unitUid, ...lineage.map(({ unit }) => unit)])] },
              ], selection, 'values');
              const unitsByUid = new Map(units!.map(record => [record.uid, record.values]));
              const current = unitsByUid.get(context.unitUid);
              const unitName = current?.['unit_name'];
              const generation = current?.['generation'];
              if (typeof unitName !== 'string' || typeof generation !== 'number') return;
              const submissions = await readConfirmedSubmissionUidsIn(tx, [...new Set(lineage.map(({ operation }) => operation))]);
              for (const [row, assertions] of revisions) {
                if (assertions.every(({ unit, operation }) => {
                  const prior = unitsByUid.get(unit);
                  return prior?.['unit_name'] === unitName && typeof prior['generation'] === 'number' &&
                    prior['generation'] < generation && submissions.has(operation);
                })) existingRows.delete(row);
              }
            }
          },
          validateRow(operation) {
            const row = operation.vertices?.[0] ?? operation.edges?.[0];
            if (row === undefined) return submissionOptions.validateRow(operation);
            const result = existingRows.get(row);
            if (result instanceof SubmissionRefused) throw result;
            return result;
          },
          async commit(operation, batch) {
            if (batch === undefined || batch.replayOnly) throw new InvalidSubmission(failure('UNIT_FINALIZED', 'This unit already has a final marker.'));
            const checked = checkOperation(id, undefined, operation, false);
            const acceptedFacts = (operation.vertices?.length ?? 0) + (operation.edges?.length ?? 0);
            const hasWrites = acceptedFacts + (operation.removals?.length ?? 0) + (operation.edgeRemovals?.length ?? 0) > 0;
            const written = hasWrites ? await withSpan('fill.agent.publish', {}, () => applyFacts(tx, checked, operation)) : 0;
            const uids = hasWrites ? await writtenFactUids(tx, draftsOf(checked, operation)) : [];
            const items = batch.items.map((item, index) => {
              const uidIndex = batch.uidIndices[index];
              const uid = uidIndex === undefined ? undefined : uids[uidIndex];
              return uid === undefined ? item : { ...item, uid };
            });
            writes.push({ checked, operation });
            result = { receipt, requestId: context.operationUid, written, duplicate: false, uids, rejected: batch.rejected, items, acceptedFacts,
              retractionsHeld: batch.retractionsHeld ?? 0, retractionsDropped: batch.retractionsDropped ?? 0,
              ...(batch.end === undefined ? {} : { end: batch.end }),
            };
            return result;
          },
        });
        const response = await staged.submit(input, requiredRelations);
        if (response.isError || result === undefined) throw new InvalidSubmission(response);
        return { ...result, response, confirmationOrder: 0 };
      }, [], true);
      if (staged !== undefined && saved.confirmationOrder > latestConfirmation) {
        latestConfirmation = saved.confirmationOrder;
        submission = staged;
      }
      for (const write of writes) countWrites(write.checked, write.operation);
      return { response: saved.response, replay: staged === undefined };
    } catch (error) {
      if (error instanceof InvalidSubmission) return { response: error.response, replay: false };
      throw error;
    }
  }
  const journal = wiring.agentUsage?.writeJournal === undefined || wiring.agent === undefined || unit.plugin.contract?.agent === undefined
    ? undefined : new AgentJournalRecorder();
  const questionFields = wiring.manifest.semanticBindings?.get(SYSTEM_QUESTION)?.fields;
  const questionTextField = questionFields?.['questionText'];
  const canAsk = unit.plugin.id === 'agent-fill' && wiring.openTextQuestion !== undefined && questionTextField !== undefined &&
    questionTextField !== questionFields?.['answerText'] && questionTextField !== questionFields?.['resolvedAt'] &&
    wiring.contract.vertex.some(kind => installsAgentQuestions(wiring.contract, kind.name, questionTextField));
  const unavailableTarget = (path: string) => ({ error: {
    code: 'TARGET_UNAVAILABLE', message: 'The target is unavailable in this view.',
    fixHint: 'Use a visible active entity from the graph.', path, retryable: false,
  } });
  const relationGrants = submission === undefined ? [] : outputs.edges.filter(edge => !agentKeyEdges.has(edge.kind)).map(edge => ({
    kind: edge.kind, fields: edge.fields.map(field => field.name), ends: edgeOutputs.filter(pair => pair.kind === edge.kind),
  }));
  const mandatory = relationGrants.length === 0 ? [] : requiredEntityRelations(wiring.contract, unit.kind.name, relationGrants);
  const commands: FillCommandPort | undefined = submission === undefined || wiring.agent === undefined ? undefined : {
    contract: wiring.contract,
    revision: graphContractVersion(wiring.contract),
    ...(edgeOnly ? {} : { primary: { kind: unit.kind.name, fields: allowedFields } }),
    relations: relationGrants,
    canRetract: false,
    canAsk,
    async execute(name, args) {
      const input = args as {
        target?: ReadRef; question?: string; place?: { target: ReadRef; line: number; column?: number }; message?: string;
      };
      if (name === 'report_problem') {
        const { target, ...place } = input.place!;
        const held = await targets.target(target);
        if (held?.file === undefined) return unavailableTarget('/place/target');
        const { repository, path } = held.file;
        const problem = { ...place, repository, path, message: input.message!.trim() };
        const { response, replay } = await submitBatch({ problems: [problem] });
        return response.isError ? response.answer as Record<string, unknown> : { status: replay ? 'duplicate' : 'accepted' };
      }
      if (name === 'open_question') return await submission!.mutate(async () => {
        const held = await targets.target(input.target!);
        if (held === undefined || (held.ref.kind === fileText.kind && held.file === undefined)) return unavailableTarget('/target');
        const scope: AgentQuestionScope = {
          kind: held.ref.kind, textField: questionTextField!, agentId: wiring.agent!.adapter.id,
          allows(candidate) {
            access.assertAllowed();
            if (signal?.aborted === true || breaker?.stop() !== undefined) return false;
            return agentTargetInScope({
              manifest: wiring.manifest, fileText, pins: codePins, withinPaths: targets.withinPaths,
              candidate: sdkReference(candidate),
            });
          },
        };
        const result = await wiring.openTextQuestion!(held.uid, input.question!, scope);
        if (result === undefined) return unavailableTarget('/target');
        if (result.status === 'opened' || result.status === 'exists') return result;
        const quota = result.status === 'quota';
        return { error: {
          code: quota ? 'NOT_AUTHORIZED' : 'INVALID_ARGUMENT',
          message: quota ? 'This attempt has opened ten new questions.' : 'The question must be meaningful plain text of 1–1024 UTF-8 bytes.',
          fixHint: quota ? 'Finish this attempt or use the existing question.' : 'Remove control characters and supply plain text.',
          retryable: false,
        } };
      });
      throw new Error('Unknown attempt command.');
    },
  };
  const attempt = wiring.agentUsage?.operationAttempt;
  const exchange = wiring.traces === undefined || runId === undefined || attempt === undefined
    ? wiring.agent?.exchange : { run: runId, traces: wiring.traces, ...attempt };
  // The attempt's phase record (ALX-3711): every command the agent asks lands in the run's trace with its phase and this
  // attempt's identity, its answer's coverage, receipt and refusal kept beside it, and the reason the turn stops read
  // from the same bounds the turn itself obeys. A turn whose run names no store keeps no phase record.
  const phases = wiring.traces === undefined || runId === undefined ? undefined : new AgentPhaseRecorder({
    identity: { run: runId, unit: id, ...attempt },
    traces: wiring.traces,
    stop: () => {
      const cut = breaker?.stop();
      if (cut !== undefined) return { bound: cut.bound === 'budget-pause' ? 'pause' : 'loop', words: cut.message };
      const spent = meter?.overBudget() ?? meter?.stop();
      if (spent !== undefined) return { bound: 'tokens', words: spent.message };
      if (signal?.aborted === true) return { bound: 'pause', words: 'the run stopped the turn' };
      return undefined;
    },
  });
  // The host opens the same authorized field at the same snapshot, with provenance in the tracked answer.
  const journalFileAccess = journal === undefined || baseGraph.valueWithAssertion === undefined ? undefined : pluginInvocationAccess({
    ...reconciliationGraph,
    value: async (...args) => {
      const fact = await baseGraph.valueWithAssertion!(...args);
      return await isPinnedFileValue(args, fact.value) ? fact : { value: null };
    },
  }, invocationScope);
  const [repository] = fileText.repositories.size === 1 ? fileText.repositories : [];
  const repositoryEdge = fileText.parent;
  const recordGraphSource = agentReads === undefined || journal === undefined || journalFileAccess === undefined ||
    unit.plugin.declaration?.agent?.acpReadFiles === true || repository === undefined || repositoryEdge === undefined ||
    !reads.some(read => (typeof read === 'string' ? read : read.kind) === fileText.kind)
    ? undefined : async (ask: Parameters<typeof agentReads.readText>[0]) => {
      const [repositoryKind, repositoryName] = repository;
      const fact = await journalFileAccess.graph.value(fileText.kind, { [fileText.path]: ask.path }, fileText.blob, {
        [repositoryEdge.role]: { kind: repositoryKind, key: { [repositoryName]: ask.repository } },
      }) as ValueWithAssertion;
      // A retained reference must describe the same blob the graph source query served at the pinned commit.
      if (fact.value === ask.blob && fact.assertionUid !== undefined) journal.toolResult('read_file', 'completed', fact.assertionUid);
    };
  // The graph reads this turn makes are told here; the bridge points the sink at its exchange recorder when it starts
  // the turn, so a read is recorded as it happens and no read waits for the end (ALX-3124).
  const graphReads: AgentGraphReadSink | undefined = exchange === undefined ? undefined : {};
  const product = wiring.manifest.productHome;
  const agentGraph = submission === undefined
    ? undefined
    : startAgentGraph({
        owner: wiring.owner, folder: wiring.productFolder,
        ...(agentReads === undefined ? {} : { reads: agentReads }),
        ...(recordGraphSource === undefined ? {} : { onSourceRead: recordGraphSource }),
      }, {
        runId: runId ?? id, unitId: id,
        ...(signal === undefined ? {} : { signal }),
        notice: () => [meter?.wrapNotice(), wiring.pause?.takeNotice()].filter((one) => one !== undefined).join('\n\n') || undefined,
        ...(commands === undefined ? {} : { commands }),
        async submit(input) {
          let response: Awaited<ReturnType<typeof submitBatch>>['response'];
          try {
            ({ response } = await submitBatch(input));
          } catch (error) {
            if (error instanceof AttemptStaleError) return failure('ATTEMPT_ENDED', 'This fill attempt is no longer active.');
            throw error;
          }
          if (!response.isError) return response;
          const error = (response.answer as { error: { code: string; message: string } }).error;
          if (error.code === 'UNIT_FINALIZED') return response;
          return failure(error.code === 'not-committed' ? 'NOT_COMMITTED' : error.code === 'revoked' ? 'TURN_CUT' : 'INVALID_ARGUMENT',
            error.message, undefined, false, 'Run madarch submit --help.');
        },
        permitsPath: targets.withinPaths,
        ...(journal === undefined ? {} : { onToolCall: (tool: string, isError: boolean) => {
          journal.toolResult(tool, isError ? 'failed' : 'completed');
        } }),
        // What madarch answered is what the agent's next request carries: metered as the context it re-sends
        // (madarch-hud54), so a unit that reads without submitting is stopped inside its own turn.
        ...(meter === undefined ? {} : { onToolAnswer: (bytes: number) => { meter.meterToolAnswer(bytes); } }),
        // What the agent read of the graph is part of its exchange: without this a run whose reads all went through
        // `cat` reported "no file opened" while its steps showed the documents it read (ALX-3124).
        ...(graphReads === undefined ? {} : { onTextRead: (read) => graphReads.tell?.(read) }),
        ...(phases === undefined ? {} : { phases }),
        ...(breaker === undefined ? {} : { breaker, onTrip }),
      });
  if (agentGraph !== undefined && process.env.MADARCH_FILL_SANDBOX === 'off') {
    progress?.('Fill agent confinement was explicitly disabled (MADARCH_FILL_SANDBOX=off).');
  }
  const summary = agentGraph === undefined ? undefined : await withSpan('fill.agent.startup', {}, async () => {
    const [guide, unfinished] = await Promise.all([
      agentSummary(wiring.manifest, unit.kind, agentGraph.reads, snapshots, product, wiring.language),
      submission!.unfinished(),
    ]);
    return unfinished.length === 0 ? guide : `${guide}\n\nCorrect these unfinished submissions using their factId.\n${JSON.stringify(unfinished)}`;
  }).catch(async error => {
      await agentGraph.close();
      rmSync(workRoot, { recursive: true, force: true });
      phases?.close();
      throw error;
    });
  const host = new PluginHost({
    ...(wiring.agent === undefined ? {} : { agent: {
      ...wiring.agent,
      ...(submission !== undefined || wiring.agent.cwd === undefined || runId === undefined ? {} : { recovery: {
        folder: join(wiring.agent.cwd, 'recovery'),
        plugin: unit.plugin.id,
        run: runId,
        // Each generation has its own receipts and starts its own conversation. Keep the original key for generation one.
        inputs: JSON.stringify([unit.lock, codePins, wiring.agent.preferences, 'fill-commands-v2',
          commands?.revision, commands?.primary, commands?.relations, commands?.canRetract, commands?.canAsk,
          ...(attempt === undefined || attempt.generation === 1 ? [] : [attempt.generation])]),
      } }),
      outputs,
      fileText,
      evidenceContracts: wiring.contract.vertex,
      ...(agentGraph === undefined ? {} : { runEndpoint: agentGraph.endpoint,
        workspaceGuide: summary,
      }),
      ...(submission === undefined ? {} : { readSubmission: () => submission?.read() }),
      ...(graphReads === undefined ? {} : { graphReads }),
      ...(meter === undefined ? {} : { meter }),
      ...(exchange === undefined ? {} : { exchange }),
      ...(breaker === undefined ? {} : { breaker }),
      ...(journal === undefined ? {} : { journal }),
      ...(journalFileAccess === undefined ? {} : { readFileFact: async (file, field) =>
        await journalFileAccess.graph.value(file.kind, file.key, field, file.keyEdges) as ValueWithAssertion,
      }),
      ...(wiring.pause === undefined ? {} : { notice: () => wiring.pause?.takeNotice() }),
      onSession: (report: PluginAgentReport) => { agentReport = report; wiring.agent?.onSession?.(report); },
    } }),
    pluginFolder,
    closure,
    // A read this turn's plugin makes through the core plugin (git) restores that plugin's packages here too
    // (madarch-64o5.72): the product's repository carries none of them.
    ...(wiring.store === undefined ? {} : { store: wiring.store }),
    repository: wiring.productFolder,
    publishedBlobManifest: wiring.manifest,
    pinnedBlobRepository: async repository => {
      const index = codePins.findIndex(pin => pin.id === repository);
      if (index < 0) throw new Error(`${location}: the fill did not pin repository ${JSON.stringify(repository)}`);
      return (await prepareInputs()).filesystemInputs[index]!.folder;
    },
    graph: access.graph,
    operations: {
      apply: async (unitId, key, operation, preconditions, contractVersion) => {
        const checked = checkOperation(unitId, contractVersion, operation);
        const execute = wiring.executeOperation;
        if (execute === undefined) throw new Error(`${location}: immediate operation authority is unavailable`);
        // Whether the graph wrote a NEW batch: an identical resubmit answers the standing receipt without running the
        // callback, and a duplicate receipt is no progress — moving the checkpoint on it would let a turn that only
        // repeats itself look like one that committed (review ALX-2214).
        let committed = false;
        const written = await execute(id, key, operation, async (tx) => {
          const answer = await applyFacts(tx, checked, operation);
          committed = true;
          return answer;
        }, preconditions);
        countWrites(checked, operation);
        // The commit is the one thing that moves the breaker's checkpoint: the calls that produced it were answered by
        // facts the graph now holds, and the turn's next stretch starts its idle and refusal series again.
        if (committed) breaker?.recordProgressCheckpoint();
        // A refusal the plugin met and answered with a corrected operation is no longer the turn's wall: the next
        // failure keeps its own cause (ALX-3123).
        contractRefusal = undefined;
        return written;
      },
      // The FINAL reconciliation (decision 0027, the stage barrier): the atomic groups the SDK's last pass decided, each
      // validated by the same helper the immediate variant uses — one interpreter, never a second — and then processed
      // under ONE graph write lock. A group whose retirements a `restrict` role or another source's standing edge still
      // holds is recorded `deferred` with its typed blockers and left untouched; every other group is written whole.
      // Nothing is split and nothing is retried here: a refusal, a revision conflict or a permission error stays one,
      // and the whole batch is rolled back with it.
      applyFinal: async (unitId, key, groups, contractVersion) => {
        const execute = wiring.executeOperation;
        if (execute === undefined) throw new Error(`${location}: immediate operation authority is unavailable`);
        // Deferring is admission, not a plugin's choice (ALX-2107): only a run whose plan holds the finalizing barrier
        // may leave a group for it, because nothing else would ever finish one.
        if (wiring.finalReconciliation !== true) throw new Error(`${location}: reconciliation 'final' requires the run's finalizing barrier in its plan`);
        assertUniqueGroupKeys(groups, location);
        const checkedGroups = groups.map(group => ({ group, checked: checkOperation(unitId, contractVersion, group.operation) }));
        const answers = new Map<string, { key: string; status: 'applied'; written: number } | { key: string; status: 'deferred'; blockers: readonly import('../graph/write.js').RetirementBlocker[] }>();
        const applied: typeof checkedGroups = [];
        // What the batch was admitted for is recorded with its receipt: the producer and the fields its plan selected,
        // so a later replay translates the recorded body by these rules and never by a second interpreter (ALX-2107).
        const result = await execute(id, key, { reconciliation: 'final', groups, source: recordedSource }, async (tx, context) => {
          // The writer's own admission of every group's retirements comes first: a grant the producer lacks, or a
          // person's own withdrawal, is a refusal — never a deferral.
          for (const { group } of checkedGroups) await admitRetirements(tx, wiring.contract, group.operation.removals ?? []);
          // One read of the whole batch, never one per group: the typed blockers of every group's retirements at once.
          const blockers = await blockedRetirementsByGroup(tx, wiring.contract, checkedGroups.map(({ group }) => ({ key: group.key, removals: group.operation.removals ?? [] })));
          // The batch's terms are named once too (ALX-3169): the groups it writes are independent, so one read answers
          // every group, and only a group whose subject an earlier group wrote is read again.
          const terms = await context.beginPreconditions(checkedGroups.map(({ group }) => group.preconditions ?? []));
          for (const { group, checked } of checkedGroups) {
            // The group's terms, under this lock and before it may apply OR defer: a group decided from a stale read is
            // a revision conflict for the whole batch, and the SDK rereads and replans instead (ALX-2107).
            await terms.check(group.preconditions ?? []);
            const held = blockers.get(group.key) ?? [];
            if (held.length > 0) {
              // A group that also states a fact is never deferred: a downstream unit may depend on that fact, and this
              // pass cannot prove it does not. The refusal names what holds the retirement.
              if ((group.operation.vertices?.length ?? 0) + (group.operation.edges?.length ?? 0) + (group.operation.edgeRemovals?.length ?? 0) > 0) throw new Error(`${location}: DEFERRED_GROUP_HAS_CREATIONS group ${group.key} would defer a creation beside a held retirement (${held.map(one => `${one.subject.kind}.${one.role}`).join(', ')})`);
              answers.set(group.key, { key: group.key, status: 'deferred', blockers: held });
              continue;
            }
            const drafts = draftsOf(checked, group.operation);
            const written = await applyPluginFacts(tx, wiring.contract, drafts, 1, { author: `${unit.plugin.id}@${unit.lock.version}` });
            // Retirement can withdraw incident edges and cascade to children. Publication can assert key edges.
            // Neither set is fully named by the drafts, so later groups must read their terms again.
            if (drafts.removals.length > 0 || drafts.vertices.some(vertex => Object.keys(vertex.keyEdges ?? {}).length > 0)) {
              terms.wroteUnnamed();
            } else {
              try { terms.wrote(await writtenSubjects(tx, drafts)); } catch { terms.wroteUnnamed(); }
            }
            applied.push({ group, checked });
            answers.set(group.key, { key: group.key, status: 'applied', written });
          }
          return { groups: groups.map(group => answers.get(group.key)!) };
        });
        // An identical resubmit answers the standing receipt without running the callback. That answer is the
        // authoritative one for THIS attempt too: the request's own digest proves the standing receipt holds the same
        // batch, and the groups it deferred are the ones this attempt may confirm — otherwise a retry of an attempt that
        // committed an all-deferred batch and died before completing could never publish what the graph already holds
        // (ALX-2113). A group the standing answer applied is no deferred reference, and nothing enters the set twice.
        for (const { checked, group } of applied) countWrites(checked, group.operation);
        if (applied.length > 0) breaker?.recordProgressCheckpoint();
        for (const group of result.groups) if (group.status === 'deferred') deferredAnswers.add(`${key}\u0000${group.key}`);
        return result as { groups: readonly ({ key: string; status: 'applied'; written: number } | { key: string; status: 'deferred'; blockers: readonly import('../graph/write.js').RetirementBlocker[] })[] };
      },
    },
    workRoot,
    filesystemInputs: repositoryInputs.filesystemInputs,
    trust: 'production',
    ...(agentMinutes === undefined ? {} : { limits: { agentUnitMs: agentMinutes * 60_000 } }),
    releaseHashes: wiring.releaseHashes ?? RELEASE_CLOSURE_HASHES,
    ...(wiring.cgroupParent === undefined ? {} : { cgroupParent: wiring.cgroupParent }),
    ...(wiring.unconfined === true ? { unconfined: true } : {}),
    ...(requests === undefined ? {} : { requests }),
  });
  // The run's spend bound cuts this turn from outside the call path (owner's decision, 2026-11-30): the breaker loses its
  // tool authority at once, so no tool call of this turn runs again, and the ACP turn in flight is cancelled with the
  // session's own bounded close. Only then does the pause become the run's visible state.
  const unbindPauseCut = wiring.pause?.bindCut((message: string): void => {
    breaker?.cut('budget-pause', message);
    host.cutAgentTurn();
  });
  /** Whether the unit's own publication carries its requests: a unit that failed publishes nothing (see below). */
  /** What the unit's answer held, kept past the try so a bound that crossed after it still keeps the result. */
  let producedCount = 0;
  let pluginStderr: string | undefined;
  try {
    const session = await host.open();
    liveSession = session;
    const cancel = (): void => { if (submission === undefined) void session.cancel(); else host.cutAgentTurn(); };
    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted === true) cancel();
    try {
      // A catalogue agent's task is the kind it fills and what that kind means, in English (owner's decision,
      // 2026-11-15): it reads the graph through the unit's own server, so no list of files, no path of the product's
      // checkout and no locale map is handed to it. Another plugin's agent part keeps its own inputs.
      const catalogueAgent = unit.plugin.contract?.agent?.catalogue === true;
      const agentInputs = unit.plugin.contract?.agent === undefined ? undefined : catalogueAgent
        ? agentTaskOf(unit.kind, outputs, wiring.contract.edge.map((edge) => ({ kind: edge.name, from: edge.from, to: edge.to })),
            mandatory.flatMap(({ kind, sides }) => sides.map(side => ({
              kind: kind.name,
              side,
              targetKinds: [...new Set(relationGrants.filter(grant => grant.kind === kind.name)
                .flatMap(grant => grant.ends.filter(pair => pair[side] === unit.kind.name)
                  .map(pair => pair[side === 'from' ? 'to' : 'from'])))].sort(byCodePoint),
              discriminatorRequired: kind.repeats === true,
            }))))
        : { contract: outputs, kinds: [unit.kind], kind: unit.kind, files: [] };
      const inventoryDigests = await publishedInventories(wiring, unit, supportOutputs, codePins, runId);
      const checkInput = wiring.addressedCheck === undefined ? {} : { addressedCheck: wiring.addressedCheck };
      const request = { unitId: id, kind: unit.kind.name, key: { pattern: patterns[0] ?? '' }, inputs: catalogueAgent && agentInputs !== undefined ? { ...agentInputs, ...checkInput } : {
        ...checkInput, ...(agentInputs ?? { ...(patterns[0] === undefined ? {} : { pattern: patterns[0] }), patterns: [...patterns] }), ...(companionSelection === undefined ? {} : { companionSelection }),
        ...(vertexSelection === undefined ? {} : { vertexSelection }),
        ...(inventoryDigests === undefined ? {} : { inventoryDigests }),
        ...(incompleteFiles ? { incompleteFiles } : {}), contract: outputs, edgeOutputs, outputKinds: outputOrder, declaredKeyEdges, repositories: repositoryInputs.repositories, ...(product === undefined ? {} : { product: { kind: product.kind, key: product.key } }), ...(unit.kind.classes === undefined ? {} : { classRules: unit.kind.classes }), ...(exclude === undefined ? {} : { exclude }), ...(wiring.paths === undefined ? {} : { paths: [...wiring.paths] }), ...(partition?.keys === undefined ? {} : { keys: partition.keys }), ...(partition?.data === undefined ? {} : { partitionData: partition.data }), ...(edgeRange === undefined ? {} : { partitionEdgeRange: edgeRange }), ...(partition?.retired === true ? { partitionRetired: true } : {}), ...(wiring.finalReconciliation === true ? { finalReconciliation: true } : {}) } };
      if (partition?.plan !== undefined) {
        const partitions: KeyPartition[] = [];
        const cursors = new Set<string>();
        let cursor: string | undefined;
        let refine = false;
        do {
          const page = await session.planOutput(request, cursor);
          partitions.push(...page.partitions);
          refine ||= page.refine === true;
          cursor = page.next;
          if (cursor !== undefined && cursors.has(cursor)) throw new Error(`${location}: repeated output planning cursor`);
          if (cursor !== undefined) cursors.add(cursor);
        } while (cursor !== undefined);
        access.assertAllowed();
        partition.plan(partitions, incompleteFiles, refine);
        return;
      }
      if (partition?.refinement !== undefined) {
        const { partitions, next } = await session.planOutput(request);
        if (next !== undefined) throw new Error(`${location}: a leaf refinement must fit in one plan response`);
        access.assertAllowed();
        if (partitions.length > 0) {
          partition.refinement(partitions);
          return;
        }
      }
      const outcome = await session.runUnit(request);
      // A bound the host recorded while this turn ran — the run's spend pause, the breaker's stop, an answer the engine
      // cannot take — is the unit's own reason, and the plugin's cause carries no typed value (review ALX-2214): it is
      // taken here, before the answer is read, so such a turn ends `unit-cancelled` and spends no retry.
      const boundStop = host.takeUnitStop(id);
      if (boundStop !== undefined) throw boundStop;
      access.assertAllowed();
      journalFileAccess?.assertAllowed();
      if (outcome.state !== 'extracted') {
        // The breaker's stop is the turn's own reason and it crosses the plugin protocol flattened, so it is recovered
        // here first: a turn it cut is not retried, whatever the plugin answered with.
        const cut = breaker?.stop();
        if (cut !== undefined) throw new UnitBoundStop(cut.bound === 'budget-pause' ? 'pause' : 'loop', cut.message);
        // The agent part's own bound is a value on the meter, and a typed error cannot cross the plugin protocol: a unit
        // that failed while its run's tokens are spent ends with that reason, and is not retried (owner's decision,
        // 2026-11-15).
        const spent = meter?.overBudget() ?? meter?.stop();
        if (spent !== undefined) throw new UnitBoundStop('tokens', spent.message);
        // A refusal of the declaration is the same wall on every attempt: the unit ends with the refusal's own code and
        // spends no retry (ALX-3123). The host states its own refusal as the cause; a refusal the plugin met comes back as
        // `extract-failed`, and the code kept from that operation names the wall. A turn that ended otherwise — a
        // process that exited, a bound — keeps its own cause and its retry.
        const refused = contractRefusalOf(outcome.cause.code, contractRefusal);
        if (refused !== undefined) throw new ContractRefusal(refused, `${import.meta.path}:1: the unit ${id} is not extracted, and its declaration refuses the answer, so it is not retried (${refused}): ${outcome.cause.message}`);
        throw unitStopped(id, outcome.cause.code, outcome.cause.message);
      }
      if (outcome.result.end.state === 'inapplicable') {
        if (edgeOnly) throw new Error(`${location}: an edge-only output cannot mark vertex applicability`);
        if (await admittedUnitFacts(wiring, asserted) !== 0) throw new Error(`${location}: inapplicable result cannot contain instances`);
        const execute = wiring.executeOperation;
        if (execute === undefined) throw new Error(`${location}: applicability operation authority is unavailable`);
        if (wholeProduct) await execute(id,'applicability',outcome.result.end,async tx => {
          const end = outcome.result.end;
          if (end.state !== 'inapplicable') throw new Error(`${location}: applicability result changed`);
          await assertApplicability(tx,wiring.contract,unit.kind.name,'inapplicable',end.searched,end.evidence.flatMap(draftEvidence),wiring,unit.plugin.id);
          await cascadeApplicability(tx,wiring.contract,wiring);
        });
        completeOutcome({plugin:unit.plugin.id,kind:unit.kind.name,outcome:'inapplicable',produced:0,end:'inapplicable',problems:0,reason:outcome.result.end.searched});
        return;
      }
      // The places the unit could not read are its problems, with their file, line and cause: one unreadable file never
      // makes the rest of the answer a silence, and the reason is where a person finds what was left out. A partial unit
      // keeps its cause and its places alike, so a file-specific problem is never hidden under the general cause.
      const problems = outcome.result.problems ?? [];
      const problemsText = problems.length === 0 ? undefined : `${String(problems.length)} place${problems.length === 1 ? '' : 's'} could not be read: ${problems.map((problem) => `${problem.repository === undefined ? '' : `${problem.repository}/`}${problem.path}:${String(problem.line)}${problem.column === undefined ? '' : `:${String(problem.column)}`} ${problem.message}`).join('; ')}`;
      // A partial answer keeps every entry it holds (owner's rule, 2026-11-15): the entries the contract and the graph
      // could take are published, and the reason — the agent's own cause, the places it could not read, and the entries
      // the contract could not take — is written beside them. Only an answer that holds nothing abstains.
      const partialReason = outcome.result.end.state === 'partial'
        ? (problemsText === undefined ? outcome.result.end.cause : `${outcome.result.end.cause}; ${problemsText}`)
        : undefined;
      const producedEntries = await admittedUnitFacts(wiring, asserted);
      producedCount = producedEntries;
      if (!edgeOnly && producedEntries > 0) {
        const execute = wiring.executeOperation;
        if (execute === undefined || wiring.sourceUid === undefined) throw new Error(`${location}: applicability operation authority is unavailable`);
        await execute(id,'applicable',{kind:unit.kind.name},async tx => {
          await assertProducedApplicability(tx,wiring.contract,unit.kind.name,wiring,unit.plugin.id);
          await cascadeApplicability(tx,wiring.contract,wiring);
        });
      }
      // A file inventory can retain an earlier publication while reporting its partial coverage. File-edge
      // successors may still use those vertices. The finalizer still sees the partial end.
      if (partialReason !== undefined && producedEntries === 0 && (!fileInventory || priorFactCount === 0)) {
        const cut = breaker?.stop();
        if (cut !== undefined) throw new UnitBoundStop(cut.bound === 'budget-pause' ? 'pause' : 'loop', cut.message);
        signal?.throwIfAborted();
        await meter?.flush();
        const stop = meter?.stop();
        if (stop !== undefined) throw unitStopped(id, 'agent-budget', stop.message);
        completeOutcome( { plugin: unit.plugin.id, kind: unit.kind.name, outcome: 'abstained', produced: 0, end: 'partial', problems: problems.length, reason: partialReason });
        progress?.(`the plugin ${unit.plugin.id} abstained: ${partialReason}`);
        return;
      }
      if (partialReason !== undefined) progress?.(`the plugin ${unit.plugin.id} answered partly and published what it held (${String(producedEntries)}): ${partialReason}`);
      // Attempt-level confirmation (decision 0027, the stage barrier): the answer's deferred references must be groups
      // THIS attempt's own command answered `deferred` for. A reference to a receipt an earlier, failed attempt wrote is
      // refused here rather than published as a promise the graph never made, and the host records the confirmed set
      // with the completion only when the answer is complete and carries no problem.
      const pluginDeferred = outcome.result.deferred ?? [];
      const unconfirmed = pluginDeferred.filter(ref => !deferredAnswers.has(`${ref.operationKey}\u0000${ref.groupKey}`));
      if (unconfirmed.length > 0) throw new Error(`${location}: CONFIRMED_DEFERRED_UNVERIFIED the answer names ${unconfirmed.map(ref => `${ref.operationKey}/${ref.groupKey}`).join(', ')}, which this attempt did not answer deferred`);
      const deferredRefs = pluginDeferred;
      const producerVersion = agentReport === undefined ? unit.lock.version : `${unit.lock.version}/${agentReport.agentId}`;
      // The outcome says whether the producer did its work, and `end`/`problems` say whether its answer is one a
      // finalizer may act on: a partial answer that published entries is a `completed` producer whose turn left places
      // unread, and both facts are recorded so nothing downstream infers completeness from the reason's words.
      completeOutcome( { plugin: unit.plugin.id, kind: unit.kind.name, producerVersion, outcome: producedEntries > 0 ? 'completed' : priorFactCount > retired ? 'unchanged' : 'empty', produced: producedEntries, end: partialReason === undefined ? 'complete' : 'partial', problems: problems.length, ...(wholeProduct ? { wholeProduct } : {}), ...(partialReason === undefined ? (problemsText === undefined ? {} : { reason: problemsText }) : { reason: partialReason }), ...(deferredRefs.length === 0 ? {} : { deferred: deferredRefs }) });
    } finally {
      // The best effort comes before the claim is released and before the session is closed: a journal that cannot be
      // written rolls back its own transaction alone and never changes what this turn answered.
      if (journal !== undefined) await wiring.agentUsage?.writeJournal?.(journal.snapshot());
      signal?.removeEventListener('abort', cancel);
      const stderr = session.stderr();
      if (stderr.file !== '') pluginStderr = stderr.file;
      await withSpan('plugin.close', { 'madarch.plugin.id': unit.plugin.id }, async () => await session.close());
    }
    // The unit's spend goes to the store whatever the unit published: a bound that crossed is the unit's end, and the
    // rows say what it spent before it stopped.
    await meter?.flush();
    const stop: AgentUsageStop | undefined = meter?.stop();
    if (stop !== undefined) {
      // What the agent produced before the cap stands (owner's decision, 2026-11-15): the unit published it, and the run
      // says it went over. A unit that produced nothing ends with the bound's reason, and the run never retries it.
      if (producedCount === 0) throw unitStopped(id, 'agent-budget', stop.message);
      progress?.(`the plugin ${unit.plugin.id} went over its bound after producing ${String(producedCount)}: its result stands. ${stop.message}`);
    }
  } catch (error) {
    // Drain any usage already observed by the meter before the attempt relinquishes its fence.
    try {
      await meter?.flush();
    } catch (usageError) {
      if (error !== usageError) throw new AggregateError([error, usageError], `${location}: plugin turn and agent usage publication failed`);
    }
    // The plugin can settle first when the loop breaker stops it. Closing the host drains any ACP usage report
    // that arrived during cancellation. If that report paused the run, its unit must be eligible for continuation.
    const cut = breaker?.stop();
    if (cut?.bound === 'budget-pause' && error instanceof UnitBoundStop && (error.bound === 'pause' || error.bound === 'loop')) {
      const stop = meter?.stop();
      if (stop?.scope === 'unit') throw new UnitBoundStop('pause', `${cut.message}. ${stop.message}`);
      if (error.bound === 'loop') throw new UnitBoundStop('pause', cut.message);
    }
    // The bound that ended this turn is written beside the phase the turn stopped in (ALX-3711): a stop by tokens, the
    // breaker, the agent's or the run's time, or a pause is a fact of the trace, not one only the run's rows hold.
    if (error instanceof UnitBoundStop) phases?.noteStop({ bound: error.bound, words: error.message });
    throw error;
  } finally {
    // The plugin's own output goes with the run (madarch-64o5.88): the unit's scratch folder is temporary, and its log is
    // the only place a plugin's own words stand.
    if (pluginStderr !== undefined && wiring.traces !== undefined && runId !== undefined && existsSync(pluginStderr)) {
      try {
        const folder = pluginLogFolder(wiring.traces, runId);
        mkdirSync(folder, { recursive: true });
        const kept = join(folder, recordFileName(unit.id, 'log'));
        copyFileSync(pluginStderr, kept);
        // The plugin's own words stand beside the run's trace, and the machine's byte bound weighs them there (ALX-2211).
        noteSideBytes(folder, statSync(kept).size);
      } catch {
        // The log is evidence, not the work: a folder that cannot be written must not fail the unit.
      }
    }
    await agentGraph?.close();
    unbindPauseCut?.();
    withSpanSync('plugin.cleanup', { 'madarch.plugin.id': unit.plugin.id }, () => rmSync(workRoot, { recursive: true, force: true }));
    phases?.close();
  }
}

interface KeyPartition {
  readonly keys: readonly import('../plugin/protocol.js').PluginKeyValues[];
  readonly data?: unknown;
  readonly retired?: true;
  readonly refine?: true;
  readonly edgeRange?: PluginEdgeRange;
}

/** A refinement must cover exactly its parent, including the gaps that can hold stale edge opinions. */
function refinementsOf(parent: KeyPartition, children: readonly KeyPartition[]): KeyPartition[] {
  if (children.length < 2) throw new Error('a partition refinement must declare at least two children');
  if (parent.edgeRange !== undefined || children.some(child => child.edgeRange !== undefined)) {
    if (parent.keys.length !== 1) throw new Error('edge ranges require one partition key');
    const lineOrder = (parent.edgeRange ?? children[0]!.edgeRange)?.lineOrder;
    let start = parent.edgeRange?.start;
    for (const [index, child] of children.entries()) {
      const range = child.edgeRange;
      const last = index === children.length - 1;
      if (child.keys.length !== 1 || canonicalKey(child.keys[0]!) !== canonicalKey(parent.keys[0]!) ||
        range === undefined || range.lineOrder !== lineOrder || range.start !== start ||
        (last ? range.end !== parent.edgeRange?.end : range.end === undefined) ||
        (range.end !== undefined && start !== undefined && compareEdgePositions(start, range.end) >= 0)) {
        throw new Error('partition refinement must declare adjacent edge ranges covering its parent');
      }
      const discriminator = edgePositionDiscriminator(range.end);
      const line = discriminator === undefined ? undefined : Number(discriminator);
      if (lineOrder === true && discriminator !== undefined &&
        (line === undefined || !Number.isSafeInteger(line) || line < 1 || String(line).padStart(16, '0') !== discriminator)) {
        throw new Error('a line-ordered partition requires a padded decimal discriminator');
      }
      start = range.end;
    }
  } else {
    const remaining = new Set(parent.keys.map(canonicalKey));
    for (const { keys } of children) for (const key of keys) {
      if (!remaining.delete(canonicalKey(key))) throw new Error('partition refinement repeats a key or names one outside its parent');
    }
    if (remaining.size !== 0) throw new Error('partition refinement omits a key of its parent');
  }
  return children.map(child => ({ ...child, refine: true, ...(parent.retired === true ? { retired: true } : {}) }));
}
/**
 * What a partitioned unit was handed: its own keys, or the partitions it descends into. `levels` is the depth the
 * plan's tree may reach and `remaining` the levels this branch may still split: both are carried down with the scope,
 * so a branch knows what it may do without asking the run (madarch-47vw.8).
 */
type PartitionScope = (KeyPartition | { readonly partitions: readonly KeyPartition[]; readonly levels?: number; readonly remaining?: number }) & {
  /** Whether the original enumeration covered all its inputs. Recorded by the root on the children it seals. */
  readonly enumerationComplete?: boolean;
};

/**
 * The levels a list of that many partitions needs to reach one partition per leaf, at a fan-out of that many children:
 * the size is halved as many times as it takes. It is the plan's own depth, computed from the size of the list the
 * plan holds, so a repository of any size has a finite one (madarch-47vw.8). A fan-out of one never descends, and
 * the list of more than one partition has no depth at all then.
 */
export function planLevels(count: number, fanout: number): number {
  if (fanout < 2) return count > 1 ? Number.POSITIVE_INFINITY : 0;
  let levels = 0;
  let size = count;
  while (size > 1) {
    size = Math.ceil(size / fanout);
    levels += 1;
  }
  return levels;
}

/**
 * Seals the children of one split: each takes a slice of the partitions, the levels the plan may reach and the levels
 * this branch may still split. A group of one partition is a leaf and runs it; a group of more is split again.
 */
export function partitionChildren(id: string, runId: string | undefined, partitions: readonly KeyPartition[], fanout: number, levels: number, enumerationComplete?: boolean): { id: string; scope: string }[] {
  const width = Math.ceil(partitions.length / fanout);
  const children: { id: string; scope: string }[] = [];
  for (let offset = 0; offset < partitions.length; offset += width) {
    const group = partitions.slice(offset, offset + width).map(({ keys, ...metadata }) => ({ ...metadata, keys: [...keys].sort((left, right) => byCodePoint(canonicalKey(left), canonicalKey(right))) }));
    const groupScope = group.length === 1 ? group[0]! : { partitions: group, levels, remaining: planLevels(group.length, fanout) };
    const scope: PartitionScope = enumerationComplete === undefined ? groupScope : { ...groupScope, enumerationComplete };
    const hash = createHash('sha256').update(JSON.stringify({ runId, scope })).digest('hex');
    children.push({ id: `${id}#${hash}`, scope: JSON.stringify(scope) });
  }
  return children;
}

function pluginsWithoutRepositorySource(wiring: Pick<PluginTurnWiring, 'manifest' | 'expectedCodeRepositories'>) {
  // A repository-source turn can still settle its previous publications with no linked repositories. It has no source
  // in which to produce a new parent, so it is an ordering predecessor for that role, not a parent producer.
  return new Set(wiring.expectedCodeRepositories === 0
    ? [...wiring.manifest.plugins ?? []].flatMap(([id, plugin]) =>
      plugin.declaration !== undefined && environmentOf(declarationOf(plugin.declaration)).repository ? [id] : [])
    : []);
}

function pluginTurnScheduling(
  wiring: Pick<PluginTurnWiring, 'manifest' | 'targets'>,
  plan: ExecutableDeclarations,
  refreshes: ReadonlyMap<string, readonly string[]>,
  withoutSource: ReadonlySet<string>,
  id: string,
  plugin: string,
  kind: string,
  edgeOnly: boolean,
) {
  const toId = (dependency: { plugin: string; kind: string }) => plannedPluginTurnId(wiring, dependency.plugin, dependency.kind);
  const after = plan.hardPredecessors(plugin, kind).map(toId).sort(byCodePoint);
  const requiredParents = !edgeOnly ? plan.keyParentRoles(kind).map(kinds => ({
    kinds,
    producers: [...new Set(plan.parentPredecessors(plugin, kind)
      .filter(dependency => kinds.includes(dependency.parent) && !withoutSource.has(dependency.plugin)).map(toId))].sort(byCodePoint),
  })) : [];
  const gated = new Set([...after, ...requiredParents.flatMap(parent => parent.producers)]);
  const afterSettled = [...new Set([...plan.unitPredecessors(plugin, kind).map(toId), ...(refreshes.get(id) ?? [])])]
    .filter(dependency => !gated.has(dependency)).sort(byCodePoint);
  return { after, ...(afterSettled.length ? { afterSettled } : {}), ...(requiredParents.length ? { requiredParents } : {}), group: plugin, concurrency: plan.concurrency.get(plugin) ?? 1 };
}

function plannedPluginTurnId(wiring: Pick<PluginTurnWiring, 'manifest' | 'targets'>, plugin: string, kind: string): string {
  const companion = wiring.manifest.plugins?.get(plugin)?.declaration?.produces.find(output => output.kind === kind)?.edgeOnly?.withKind;
  return pluginTurnUnitId(plugin, kind, selectedVertex(wiring, companion ?? kind));
}

/** The preview and stage use the same scheduling decisions for each declared root. */
export function pluginTurnStepPlan(
  wiring: Pick<PluginTurnWiring, 'manifest' | 'targets' | 'expectedCodeRepositories' | 'productFolder' | 'declarations'>,
  plan = declarationsFor(wiring),
  refreshes = plan.refreshes ?? applicabilityRefreshes(wiring, plan),
): readonly import('../model/fill-step-view.js').FillStepDefinition[] {
  const withoutSource = pluginsWithoutRepositorySource(wiring);
  const stage = PLUGIN_TURN_STAGE_ID;
  const turns = declaredPluginTurns(wiring, plan).map(unit => {
    const { id } = unit;
    const plugin = unit.plugin.id, kind = unit.kind.name;
    const schedule = pluginTurnScheduling(wiring, plan, refreshes, withoutSource, id, plugin, kind, edgeOnlyOutput(unit) !== undefined);
    const after = [...schedule.after, ...(schedule.afterSettled ?? []), ...(schedule.requiredParents ?? []).flatMap(parent => parent.producers)];
    return { stage, id, plugin, kind, after };
  });
  if (turns.length === 0) return [];
  const missing = missingKindRoots(plan).map(root => ({ stage, id: root.id, plugin: null, kind: root.scope, after: [] }));
  const roots = [...turns, ...missing];
  return [...roots, { stage, id: FINALIZE_RETIREMENTS_UNIT, plugin: null, kind: null, after: roots.map(root => root.id) }];
}

function missingKindRoots(plan: Pick<ExecutableDeclarations, 'errors'>) {
  const kinds = [...new Set(plan.errors.map(error => error.kind))].sort(byCodePoint);
  return kinds.map(kind => ({ id: `${MISSING_KIND_UNIT}${kind}`, scope: kind }));
}

/** The fill stage of the plugin turns: the units are the manifest's, the work is each plugin's own. */
export function createPluginTurnStage(wiring: PluginTurnWiring): FillStage {
  const declarationPlan = declarationsFor(wiring);
  const refreshes = declarationPlan.refreshes ?? applicabilityRefreshes(wiring, declarationPlan);
  const withoutSource = pluginsWithoutRepositorySource(wiring);
  return {
    ...pluginTurnStageDeclaration([...(wiring.manifest.plugins?.values() ?? [])].reduce((sum, plugin) => sum + (plugin.declaration?.concurrency ?? 1), 0)),
    unitScheduling(id, scope) {
      // The run's finalizing barrier stands on the roots its own plan recorded in its scope, and is never carried
      // into a later run: the retractions it finishes belong to the run that recorded them.
      if (id === FINALIZE_RETIREMENTS_UNIT) return finalizeRetirementsScheduling(scope);
      // A kind nothing produces is planned as one unit that fails with the plan's error, so the run reports that kind
      // and the others still run (madarch-64o5.60).
      if (id.startsWith(MISSING_KIND_UNIT)) return { after: [], group: id, concurrency: 1 };
      const unit = unitOf(wiring, id);
      const plan = declarationPlan;
      return pluginTurnScheduling(wiring, plan, refreshes, withoutSource, addressedCheckProducer(id), unit.plugin.id, unit.kind.name, edgeOnlyOutput(unit) !== undefined);
    },
    async requiredParentAvailable(tx, kinds) {
      const file = resolveFileText(wiring.manifest).kind;
      if (await activeParentExistsIn(tx, kinds.filter(kind => kind !== file))) return true;
      if (!kinds.includes(file)) return false;
      return await activeFileParentExistsIn(tx, wiring.contract, wiring.pinnedRepositories, wiring.manifest);
    },
    async plan() {
      const plan = declarationPlan;
      const units = await planPluginTurns(wiring);
      // A request nothing in the manifest can produce fails with the reason, never as a run that succeeded with no units
      // (madarch-64o5.49): kinds the agent covers are never here, because a plan that leaves them to it asks for one. A
      // kind the product cannot fill and nothing else runs for is the request's own answer, and it says why.
      if (units.length === 0 && plan.errors.length + plan.skipped.length > 0) {
        throw new Error(`${wiring.manifest.file}:1: nothing the fill was asked for has a producer: ${[
          ...plan.errors.map((error) => error.message),
          ...plan.skipped.map((skip) => `kind "${skip.kind}" ${skip.fields.length === 0 ? '' : `(the ${skip.fields.length === 1 ? 'field' : 'fields'} ${skip.fields.map((field) => `"${field}"`).join(', ')}) `}is skipped: ${skip.reason}`),
        ].join('; ')}`);
      }
      // A kind nothing produces is planned as one unit whose failure carries the plan's error, so that kind fails and
      // the others run.
      const missing = missingKindRoots(plan);
      // The run's finalizing barrier (decision 0027): one service root over the roots this plan selected, so the units'
      // deferred retirements are finished in the run that recorded them and a run that selected nothing has none. The
      // scope is the plan's own record of what the barrier waits for, written with the plan row and read back by
      // `unitScheduling`, so the plan and the admission can never disagree.
      const roots = [...units.map((unit) => unit.id), ...missing.map((unit) => unit.id)];
      const barrier = roots.length === 0 ? [] : [{ id: FINALIZE_RETIREMENTS_UNIT, scope: finalizeRetirementsScope(roots) }];
      return { units: [...units.map((unit) => ({ id: unit.id, scope: unit.kind.name })), ...missing, ...barrier],
        coverage: units.length === 0 && missing.length === 0 ? 'nothing-found' as const : 'planned' as const };
    },
    async execute(unit, context) {
      const scopedWiring: PluginTurnWiring = {
        ...wiring,
        addressedCheck: context.addressedCheck,
        // What the run's plan says decides: a plan without the finalizing barrier admits no final batch (ALX-2107).
        finalReconciliation: context.finalizerPlanned ?? wiring.finalReconciliation,
        ...(wiring.agentUsage === undefined ? {} : { agentUsage: {
          ...wiring.agentUsage, run: context.runId ?? wiring.agentUsage.run,
          ...(context.operationAttempt === undefined ? {} : { operationAttempt: context.operationAttempt }),
          ...(context.writeAgentUsage === undefined ? {} : { write: context.writeAgentUsage }),
          ...(context.writeAgentJournal === undefined ? {} : { writeJournal: context.writeAgentJournal }),
        } }),
        sourceUid: context.operationSourceUid,
        ...(context.operationUnitUid === undefined ? {} : { operationUnitUid: context.operationUnitUid }),
        openTextQuestion: context.openTextQuestion,
        executeOperation: context.executeOperation === undefined ? undefined : (_unit, key, request, apply, preconditions, agentSubmission) => context.executeOperation!(key, request, apply, preconditions, agentSubmission),
      };
      /** The fan-out one split of this run may seal: the run's own effective limit, never the stage's default. */
      const fanout = context.split?.fanout ?? DEFAULT_SPLIT_BOUNDS.fanout;
      /** The depth this run allows a split to nest to: the run's own effective limit. */
      const runDepth = context.split?.depth ?? DEFAULT_SPLIT_BOUNDS.depth;
      if (unit.id.startsWith(MISSING_KIND_UNIT)) {
        const kind = unit.id.slice(MISSING_KIND_UNIT.length);
        throw new Error(declarationPlan.errors.find((error) => error.kind === kind)?.message ?? `${wiring.manifest.file}:1: kind "${kind}" has no producer`);
      }
      if (unit.id === FINALIZE_RETIREMENTS_UNIT) return await finalizeRetirements(wiring, context);
      const selected = unitOf(wiring, unit.id);
      if (context.inapplicableParentKinds !== undefined) {
        // Publish an empty boundary for readers and the finalizer without opening the producer or recording a kind-wide mark.
        context.completeOutcome?.({
          plugin: selected.plugin.id, kind: selected.kind.name, producerVersion: selected.lock.version,
          outcome: 'inapplicable', produced: 0, end: 'inapplicable', problems: 0,
          reason: `Required parent role is not applicable: ${context.inapplicableParentKinds.join(', ')}`,
        });
        return { outcome: 'draft' };
      }
      const partitioned = selected.plugin.declaration?.produces.some((output) => (output.kind === selected.kind.name || output.kind === '*') && output.partition === 'key') === true;
      if (!partitioned) {
        await runPluginTurn(scopedWiring, unit.id, context.completeOutcome ?? (() => { throw new Error(`${import.meta.path}:1: operation outcome authority unavailable`); }), context.progress, context.signal, trackedPluginAnswerer(context.graph), context.runId);
        return { outcome: 'draft' };
      }
      const childScope = unit.id.includes('#') ? JSON.parse(unit.scope) as PartitionScope : undefined;
      if (context.sealedChildren !== undefined) {
        if (context.runId === undefined) throw new Error('partition barrier requires a run identity');
        const partitions = context.sealedChildren.map((child) => ({ runId: context.runId!, unitId: child.unitId, generation: child.generation }));
        const outcome = await pluginPartitionOutcome(wiring.owner, partitions);
        if (!outcome.complete) throw new Error(`partitioned output ${unit.id} did not complete; earlier graph opinions remain unchanged`);
        // The joined parent carries what its parts reported: a part that ended partially, or left places unread, leaves
        // the joined completion with that same terminal state and problem count. Its facts are published and the run goes
        // on, while the barrier and a deferred replay read the decorations and refuse the answer (ALX-2106).
        const enumerations = childScope === undefined ? context.sealedChildren.map(child =>
          child.scope === undefined ? undefined : (JSON.parse(child.scope) as PartitionScope).enumerationComplete) : [];
        const pins = await wiring.snapshots.pins();
        const wholeProduct = enumerations.length > 0 && enumerations.every(complete => complete === true) &&
          wholeProductScope(wiring, selected.kind.name, pins.filter(pin => pin.form !== 'product').length);
        const end = enumerations.includes(false) ? 'partial' : outcome.end;
        context.completeOutcome?.({ plugin: selected.plugin.id, kind: selected.kind.name, producerVersion: selected.lock.version, outcome: outcome.produced > 0 ? 'completed' : outcome.unchanged ? 'unchanged' : 'empty', produced: outcome.produced, end, problems: outcome.problems, ...(wholeProduct ? { wholeProduct } : {}) });
        return { outcome: 'draft' };
      }
      if (childScope !== undefined && 'keys' in childScope) {
        let outcome: import('./producer-outcomes.js').ProducerOutcomeDraft | undefined;
        let refinement: readonly KeyPartition[] | undefined;
        await runPluginTurn(scopedWiring, unit.id, value => { outcome = value; context.completeOutcome?.(value); }, context.progress, context.signal, trackedPluginAnswerer(context.graph), context.runId, {
          ...childScope, ...(childScope.refine === true ? { refinement: (partitions) => { refinement = partitions; } } : {}),
        });
        if (refinement !== undefined) {
          if (fanout < 2) return { outcome: 'blocked', reason: 'a partition refinement needs room for at least two children' };
          const partitions = refinementsOf(childScope, refinement);
          const levels = unit.id.split('#').length - 1 + planLevels(partitions.length, fanout);
          return { outcome: 'split', children: partitionChildren(unit.id, context.runId, partitions, fanout, levels), plan: { kind: 'key-plan', levels } };
        }
        if (!['completed', 'empty', 'unchanged', ...(edgeOnlyOutput(selected) === undefined ? [] : ['abstained'])].includes(outcome?.outcome ?? '')) throw new Error(`partition ${unit.id} did not complete; earlier accepted operations remain committed`);
        return { outcome: 'draft' };
      }
      if (childScope !== undefined && 'partitions' in childScope) {
        // The plan's tree: every leaf holds one partition, so a partition's writes have their own unit identity and
        // their own receipt, and a branch that runs out of levels before its list is a leaf is blocked with the reason
        // (madarch-47vw.8). A scope the old planner sealed carries no level: it is split with the run's own fan-out
        // and the depth its own size needs, so it descends into leaves as well.
        const legacy = childScope.remaining === undefined;
        const remaining = legacy ? planLevels(childScope.partitions.length, fanout) : childScope.remaining;
        if (!Number.isFinite(remaining)) {
          return { outcome: 'blocked', reason: `the run allows ${String(fanout)} child${fanout === 1 ? '' : 'ren'} per split and the plan holds ${String(childScope.partitions.length)} partitions: it cannot descend into one partition per leaf` };
        }
        if (remaining > 0) {
          const levels = legacy ? runDepth + remaining : (childScope.levels ?? remaining);
          return { outcome: 'split', children: partitionChildren(unit.id, context.runId, childScope.partitions, fanout, levels), plan: { kind: 'key-plan', levels } };
        }
        return { outcome: 'blocked', reason: `the key plan of ${unit.id} has no level left and still holds ${String(childScope.partitions.length)} partitions: the plan's own depth is exhausted` };
      }
      let planned: readonly KeyPartition[] = [];
      let incomplete = false;
      let refine = false;
      let inapplicable = false;
      await runPluginTurn(scopedWiring, unit.id, outcome => {
        inapplicable = outcome.outcome === 'inapplicable';
        if (context.completeOutcome === undefined) throw new Error(`${import.meta.path}:1: operation outcome authority unavailable`);
        context.completeOutcome(outcome);
      }, context.progress, context.signal, trackedPluginAnswerer(context.graph), context.runId, { plan: (partitions, partial, refineLeaves) => { planned = partitions; incomplete = partial; refine = refineLeaves; } });
      if (inapplicable) return { outcome: 'draft' };
      if (refine && edgeOnlyOutput(selected) === undefined) throw new Error('partition refinement requires edge-only output');
      const declaredKey = wiring.contract.vertex.find((vertex) => vertex.name === selected.kind.name)?.key ?? [];
      const seen = new Set<string>();
      const partitions = planned.map((partition): KeyPartition => {
        if (partition.keys.length === 0) throw new Error('an output partition must declare at least one key');
        if (partition.edgeRange !== undefined) throw new Error('edge ranges may only refine a sealed partition');
        const keys = partition.keys.map((key) => {
          if (Object.keys(key).sort(byCodePoint).join('\0') !== [...declaredKey].sort(byCodePoint).join('\0')) throw new Error(`partition key does not match ${selected.kind.name} declared key`);
          const canonical = canonicalKey(key);
          if (seen.has(canonical)) throw new Error(`duplicate output partition key ${canonical}`);
          seen.add(canonical);
          return key;
        }).filter((key) => selectedVertex(wiring, selected.kind.name) === undefined || entityIdOf(wiring, selected.kind.name, key) === selectedVertex(wiring, selected.kind.name));
        return { keys, ...(partition.data === undefined ? {} : { data: partition.data }), ...(refine ? { refine: true as const } : {}) };
      }).filter((partition) => partition.keys.length > 0);
      // Prior identities remain work even when enumeration is empty: missing keys retract only their own scoped fields.
      const priorKeys = edgeOnlyOutput(selected) === undefined
        ? (await producerEntities(wiring.owner, wiring.contract, selected.kind.name, scopedWiring.sourceUid!)).map(entity => entity.key)
        : await producerEdgeKeys(wiring.owner, scopedWiring.sourceUid!, installedEdgePairs(wiring, selected));
      for (const key of priorKeys) {
        if (wiring.paths !== undefined && !wiring.paths.some((path) => typeof key.path === 'string' && (key.path === path || key.path.startsWith(`${path.endsWith('/') ? path.slice(0, -1) : path}/`)))) continue;
        if (selectedVertex(wiring, selected.kind.name) !== undefined && entityIdOf(wiring, selected.kind.name, key) !== selectedVertex(wiring, selected.kind.name)) continue;
        if (!seen.has(canonicalKey(key))) { seen.add(canonicalKey(key)); partitions.push({ keys: [key], retired: true, ...(refine ? { refine: true } : {}) }); }
      }
      if (partitions.length === 0) {
        const pins = await wiring.snapshots.pins();
        const wholeProduct = !incomplete && wholeProductScope(wiring, selected.kind.name, pins.filter(pin => pin.form !== 'product').length);
        const companion = edgeOnlyOutput(selected)?.withKind;
        const abstained = companion !== undefined && (incomplete || wiring.paths !== undefined || selectedVertex(wiring, companion) !== undefined);
        context.completeOutcome?.( { plugin: selected.plugin.id, kind: selected.kind.name, producerVersion: selected.lock.version, outcome: abstained ? 'abstained' : 'empty', produced: 0, end: incomplete || abstained ? 'partial' : 'complete', problems: 0, ...(wholeProduct ? { wholeProduct } : {}) });
        return { outcome: 'draft' };
      }
      // The plan's tree, at the run's own fan-out: one partition per leaf, and the levels that list needs to get
      // there. The plan declares its own depth, so a repository of any size nests as deep as its size asks and no
      // deeper (madarch-47vw.8).
      if (fanout < 2 && partitions.length > 1) {
        return { outcome: 'blocked', reason: `the run allows ${String(fanout)} child${fanout === 1 ? '' : 'ren'} per split and the plan holds ${String(partitions.length)} partitions: it cannot descend into one partition per leaf` };
      }
      const levels = Math.max(1, planLevels(partitions.length, fanout));
      return { outcome: 'split', children: partitionChildren(unit.id, context.runId, partitions, fanout, levels, !incomplete), plan: { kind: 'key-plan', levels } };
    },
  };
}

/** The stage's id, as a workflow may name it. */
export { PLUGIN_TURN_STAGE_ID };

/**
 * The run's finalizing barrier (decision 0027): finish what the units of this run deferred, in the order the reader
 * ordered them (the dependency graph of the recorded bodies and blockers, ALX-2113), and never report a run succeeded
 * while a confirmed deferred group is still open. Each group is replayed through the closed seam — a reference only, the
 * writer reading the original receipt under its own lock — so no repository is read again and no body is handed over
 * here. A group the writer still finds blocked ends the barrier with the subject and the role or edge that holds it;
 * repeating it would change nothing, and a run that swallowed it would report a success the graph does not hold.
 */
async function finalizeRetirements(wiring: PluginTurnWiring, context: StageContext): Promise<StageExecutionResult> {
  const read = context.openDeferred;
  if (read === undefined) throw new Error(`${wiring.manifest.file}:1: the finalizing unit "${FINALIZE_RETIREMENTS_UNIT}" has no seam to read the deferred groups it must finish`);
  const groups = await read();
  if (groups.length === 0) {
    // Nothing was deferred: the barrier writes no graph fact at all and finishes cleanly without running a plugin.
    context.completeOutcome?.({ plugin: FINALIZE_RETIREMENTS_UNIT, kind: FINALIZE_RETIREMENTS_UNIT, outcome: 'empty', produced: 0, end: 'complete', problems: 0 });
    return { outcome: 'draft' };
  }
  const replay = context.replayDeferredOperation;
  if (replay === undefined) {
    throw new Error(`${wiring.manifest.file}:1: the finalizing unit "${FINALIZE_RETIREMENTS_UNIT}" has ${String(groups.length)} open deferred group${groups.length === 1 ? '' : 's'} (${groups.map((group) => `${group.unitId}/${group.operationKey}/${group.groupKey}`).join(', ')}) and the run wired no replay seam: refusing rather than leaving them unfinished`);
  }
  let written = 0;
  // The reader answered the groups in the one order they can be replayed in: edge retirements first, an identity a
  // `restrict` child holds after the group that retires that child, and a subject another source's ordinary edge holds
  // after the group that retires the edge's other end. The stage never re-sorts what the reader ordered (ALX-2113).
  for (const group of groups) {
    const answer = await replay({ unitId: group.unitId, generation: group.generation, operationKey: group.operationKey, groupKey: group.groupKey });
    if (answer.status === 'blocked') {
      const held = answer.blockers.map((blocker) => `${blocker.subject.kind} ${canonicalJson(blocker.subject.key)} is still held by ${blocker.reason === 'restrict' ? `the ${blocker.role} role of a ${blocker.child} through ${blocker.edge}` : `the ${blocker.edge} edge`}`);
      throw new Error(`${wiring.manifest.file}:1: BLOCKED_DEFERRED_GROUP the deferred group ${group.groupKey} of ${group.unitId} generation ${String(group.generation)} (receipt ${group.operationKey}) cannot be replayed: ${held.join('; ')}`);
    }
    written += answer.written;
  }
  context.completeOutcome?.({ plugin: FINALIZE_RETIREMENTS_UNIT, kind: FINALIZE_RETIREMENTS_UNIT, outcome: written === 0 ? 'unchanged' : 'completed', produced: 0, end: 'complete', problems: 0 });
  context.progress(`the finalizing barrier replayed ${String(groups.length)} deferred group${groups.length === 1 ? '' : 's'}: ${String(written)} statement${written === 1 ? '' : 's'}`);
  return { outcome: 'draft' };
}

/**
 * The stable service root of the run's finalizing barrier (decision 0027): a unit of the plugin turn
 * stage, never a plugin id and never a producer of facts. It waits for the roots one plan selected and
 * finishes what the units deferred.
 */
export { FINALIZE_RETIREMENTS_UNIT };

/**
 * The canonical scope of the finalizing barrier: the sorted unique root unit ids the plan selected, the
 * `missing:` units a kind no producer fills included. The barrier itself and the children a split sealed
 * are never roots of it — a child is confirmed through its parent's join, and the barrier cannot wait on
 * itself. Written with the plan row and read back by `unitScheduling`, so both answer the same list.
 */
export function finalizeRetirementsScope(rootIds: readonly string[]): string {
  const roots = [...new Set(rootIds.filter((id) => id !== FINALIZE_RETIREMENTS_UNIT && !id.includes('#')))].sort(byCodePoint);
  return JSON.stringify({ roots });
}

/**
 * The barrier's dependencies: every root its plan recorded, one group of one unit, and no reuse across runs.
 * A scope that names no root is a plan fault rather than a barrier that waits for nothing, so it refuses.
 */
export function finalizeRetirementsScheduling(scope: string | undefined): { readonly after: readonly string[]; readonly group: string; readonly concurrency: number; readonly reuseAcrossRuns: boolean } {
  if (scope === undefined) throw new Error(`${import.meta.path}:1: the finalizing unit "${FINALIZE_RETIREMENTS_UNIT}" stands planned with no plan scope, so nothing says which roots it waits for`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(scope);
  } catch {
    throw new Error(`${import.meta.path}:1: the plan scope of the finalizing unit "${FINALIZE_RETIREMENTS_UNIT}" is not JSON: ${JSON.stringify(scope)}`);
  }
  const roots = parsed !== null && typeof parsed === 'object' ? (parsed as { roots?: unknown }).roots : undefined;
  // A scope that names no root waits for nothing, and a plan that selected nothing has no finalizing work: the
  // barrier refuses an empty list as a plan fault instead of running with no dependency at all.
  if (!Array.isArray(roots) || roots.length === 0 || !roots.every((root) => typeof root === 'string')
    || roots.some((root: string) => root === FINALIZE_RETIREMENTS_UNIT || root.includes('#'))) {
    throw new Error(`${import.meta.path}:1: the plan scope of the finalizing unit "${FINALIZE_RETIREMENTS_UNIT}" names no root ids: ${JSON.stringify(scope)}`);
  }
  const ordered = [...new Set(roots as string[])].sort(byCodePoint);
  // The plan row's scope is the canonical form and nothing else: a list the reader would normalise differently is a
  // plan this stage cannot answer for, so it refuses instead of waiting for roots the plan never selected.
  if (finalizeRetirementsScope(ordered) !== scope) throw new Error(`${import.meta.path}:1: the plan scope of the finalizing unit "${FINALIZE_RETIREMENTS_UNIT}" is not canonical: ${JSON.stringify(scope)}`);
  return { after: ordered, group: FINALIZE_RETIREMENTS_UNIT, concurrency: 1, reuseAcrossRuns: false };
}

/** The id prefix of the one unit a kind nothing produces is planned as: its failure carries the plan's error. */
const MISSING_KIND_UNIT = 'missing:';
