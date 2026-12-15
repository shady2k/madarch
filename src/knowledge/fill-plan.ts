import { captureDeclarationPlan, InvalidFillSelection, type FillAdmission, type FillAdmissionSettings, type FillExecutorChoice } from '../fill/admission.js';
import { canonicalJsonDigest } from '../model/canonical.js';
import { assertPluginTurnsEnabled } from '../product/manifest/fill-config.js';
import { engineFirstFillStages } from '../product/manifest/workflows.js';
import { DEFAULT_ORCHESTRATOR_LIMITS } from '../fill/orchestrator.js';
import type { FillStep, FillStepDefinition } from '../model/fill-step-view.js';
import { countFillSteps, projectFillSteps, runnableSteps } from './fill-steps.js';
import { readFillTargets } from './fill-targets.js';
/**
 * The plan one fill press asks a person to confirm (madarch-64o5.63, decision 0035 items 1, 11 and 22): which plugin fills
 * which field of which kind, which fields are the agent's, and which kinds nothing in the manifest can produce at all. The
 * CLI and the fill route answer the same view, so the wiki's fill page and `madarch fill` can never say different things
 * about the same press.
 */
import type { KindApplicability } from '../graph/applicability.js';
import { applicabilityAncestors, applicabilityRefreshes, pluginTurnStepPlan, pluginTurnUnitId } from '../fill/plugin-turns.js';
import { byCodePoint } from '../model/order.js';
import type { KindsManifest } from '../product/manifest/kinds.js';
import { prerequisiteKinds, planManifestFill, type AgentNeed, type FillPlanError, type FillPlanSkip } from '../plugin/fill-declarations.js';

/** One field of a selected kind and the plugins that fill it, in the order the kind's turns run. */
export interface FillPlanField {
  readonly field: string;
  /** The field's reader-facing name from its declaration, when it declares one. */
  readonly labels?: Readonly<Record<string, string>>;
  readonly producers: readonly string[];
}

/** One selected kind's place in the plan. */
export interface FillPlanKind {
  readonly kind: string;
  /**
   * The kind's reader-facing name per interface language, as its declaration writes it (ALX-3122): the preparation panel
   * and a run's page name a kind by these words, never by the key of a kind the sidebar happens to leave out.
   */
  readonly labels?: Readonly<Record<string, { readonly one: string; readonly many: string }>>;
  readonly fields: readonly FillPlanField[];
  /** The fields an agent fills, alone or beside a producer it refines. */
  readonly agentFields: readonly string[];
  /** This kind has an agent producer and no deterministic producer. */
  readonly agentOnly?: true;
  readonly applicability: KindApplicability;
}

/** One unit the plan will run: an output of a plugin for a kind. */
export interface FillPlanUnit {
  readonly plugin: string;
  readonly kind: string;
}

/** The whole plan of one press, as the command and the route answer it. */
export interface FillPlanView {
  /** The plugins the manifest declares, with their names for a reader (an id when a declaration names none). */
  readonly plugins: readonly { readonly name: string; readonly labels: Readonly<Record<string, string>>; readonly agent: boolean }[];
  /** The selected kinds in the order their turns run, every dependency before its dependant. */
  readonly selectedKinds: readonly string[];
  /** The kinds the person asked for (the dependencies are the rest of `selectedKinds`). */
  readonly requestedKinds: readonly string[];
  /** The prerequisites the plan added, with the kind whose request brought each one in. */
  readonly added: readonly { readonly kind: string; readonly neededBy: string }[];
  /** The plugins that run, in plan order. */
  readonly order: readonly string[];
  readonly units: readonly FillPlanUnit[];
  readonly steps: readonly FillStep[];
  readonly runnableCount: number;
  readonly planningClosed: boolean;
  readonly stepCounters: ReturnType<typeof countFillSteps>;
  readonly kinds: readonly FillPlanKind[];
  /** Catalogue-only prerequisites have no producer and remain empty; they do not block the walk. */
  readonly emptyKinds: readonly { readonly kind: string; readonly state: 'no-producer-declared' }[];
  /** The kinds and fields the agent fills: such a plan runs only once an agent is chosen for it. */
  readonly needsAgent: readonly AgentNeed[];
  /** The kinds whose declaration names a plugin the manifest does not hold: a manifest error. */
  readonly errors: readonly FillPlanError[];
  /** True when the plan runs only deterministic plugins: the agent's fields stay unfilled by this press. */
  readonly pluginsOnly: boolean;
  /** The kinds and fields no enabled producer fills in a product without an agent: skipped, with the reason. */
  readonly skipped: readonly (FillPlanSkip & {readonly applicability?: KindApplicability; readonly conditional?: true})[];
}

/** The plan a press of the selected kinds plans; the agent is always offered, and `needsAgent` says where it is required. */
export function fillPlanView(
  manifest: KindsManifest,
  folder: string,
  selectedKinds?: readonly string[],
  requestedKinds?: readonly string[],
  entries: readonly { readonly kind: string; readonly reason: 'requested' | 'dependency'; readonly namedBy: string }[] = [],
  pluginsOnly = false,
  applicability: readonly KindApplicability[] = [],
  options: {
    readonly executable?: ReturnType<typeof planManifestFill>;
    readonly stepDefinitions?: readonly FillStepDefinition[];
    readonly retries?: number;
    readonly vertex?: string;
  } = {},
): FillPlanView {
  const { executable, stepDefinitions, retries, vertex } = options;
  // The full plan is what the page shows: every field's producer, the agent's fields, and a missing plugin's error. A
  // plugins-only press runs the deterministic part; the same view says which fields nobody will fill this time.
  const plan = (!pluginsOnly ? executable : undefined)
    ?? planManifestFill(manifest, folder, selectedKinds, true, requestedKinds);
  const run = executable ?? (pluginsOnly ? planManifestFill(manifest, folder, selectedKinds, false, requestedKinds, true) : plan);
  const agent = (plugin: string): boolean => manifest.plugins?.get(plugin)?.declaration?.agent !== undefined;
  const absent = new Set(applicability.filter(mark => mark.state === 'inapplicable').map(mark => mark.kind));
  const absentAgentNeeds = pluginsOnly ? [] : plan.agentNeeds.filter(({kind}) => absent.has(kind));
  const refreshes = absentAgentNeeds.length === 0 ? undefined : applicabilityRefreshes({ manifest }, plan);
  const conditional = new Set(absentAgentNeeds.filter(({kind}) => (
    [...applicabilityAncestors(manifest, kind)].some(name => (manifest.kinds.get(name)?.applicability?.markers.length ?? 0) > 0) ||
    plan.order.some(plugin => agent(plugin) && refreshes?.has(pluginTurnUnitId(plugin, kind)))
  )).map(need => need.kind));
  const skipsAgent = (kind: string): boolean => absent.has(kind) && !conditional.has(kind);
  const deterministicKinds = new Set([...plan.outputs]
    .filter(([plugin]) => !agent(plugin))
    .flatMap(([, outputs]) => [...outputs.keys()]));
  const agentKinds = new Set(plan.agentNeeds.map((need) => need.kind));
  // A prerequisite can have agent fields even when the plan leaves its extraction for a direct request.
  const deferredAgentKinds = new Set(plan.skipped
    .filter((entry) => entry.code === 'agent-not-asked')
    .map((entry) => entry.kind));
  const kinds = plan.selectedKinds.map((kind) => {
    const declared = manifest.kinds.get(kind)?.fields ?? [];
    const fields = [...plan.fieldProducers(kind)].map(([field, producers]) => {
      const labels = declared.find((one) => one.name === field)?.labels;
      return { field, producers, ...(labels === undefined ? {} : { labels: { ...labels } }) };
    });
    const agentOnly = (agentKinds.has(kind) || deferredAgentKinds.has(kind)) && !deterministicKinds.has(kind);
    const words = manifest.kinds.get(kind)?.labels;
    return { kind, ...(words === undefined ? {} : { labels: { ...words } }), fields, applicability: applicability.find(mark => mark.kind === kind) ?? {kind,state:'not-searched' as const,reason:'No applicability search recorded',evidence:[],contested:false}, agentFields: fields.filter((entry) => entry.producers.some(agent)).map((entry) => entry.field), ...(agentOnly ? { agentOnly: true as const } : {}) };
  });
  const units = run.order.flatMap((plugin) => run.selectedKinds
    .filter((kind) => run.outputs.get(plugin)?.has(kind) === true && !(agent(plugin) && skipsAgent(kind)))
    .map((kind) => ({ plugin, kind })));
  const plugins = [...(manifest.plugins?.values() ?? [])]
    .flatMap((plugin) => plugin.declaration === undefined ? [] : [{ name: plugin.declaration.name, labels: { ...(plugin.declaration.labels ?? {}) }, agent: plugin.declaration.agent !== undefined }])
    .sort((left, right) => byCodePoint(left.name, right.name));
  const definitions = stepDefinitions ?? (() => {
    const wiring = { manifest, productFolder: folder, targets: { kinds: run.selectedKinds, vertex }, expectedCodeRepositories: manifest.productIdentity?.repos.length ?? 1 };
    return pluginTurnStepPlan(wiring, run, applicabilityRefreshes(wiring, run));
  })();
  const steps = projectFillSteps(definitions, (retries ?? DEFAULT_ORCHESTRATOR_LIMITS.retries) + 1, undefined, false, `${manifest.file}:1`)
    .map(step => ({ ...step, executorType: step.plugin === null ? 'engine' as const : agent(step.plugin) ? 'agent' as const : 'plugin' as const }));
  return {
    steps, runnableCount: runnableSteps(steps), planningClosed: false, stepCounters: countFillSteps(steps),
    plugins,
    selectedKinds: plan.selectedKinds,
    requestedKinds: [...new Set(requestedKinds ?? entries.filter((entry) => entry.reason === 'requested').map((entry) => entry.kind))],
    added: entries.filter((entry) => entry.reason === 'dependency').map((entry) => ({ kind: entry.kind, neededBy: entry.namedBy })),
    order: run.order,
    units,
    kinds,
    emptyKinds: plan.emptyKinds,
    needsAgent: plan.agentNeeds.filter(need => !skipsAgent(need.kind)),
    errors: plan.errors,
    pluginsOnly,
    skipped: [...plan.skipped, ...kinds.filter(entry => absent.has(entry.kind)).map(entry => ({
      kind:entry.kind,fields:entry.agentFields,reason:entry.applicability.reason,applicability:entry.applicability,
      ...(conditional.has(entry.kind) ? {conditional:true as const} : {}),
    }))],
  };
}

function selectionOf(manifest: KindsManifest, selected: readonly string[] | undefined, vertex: string | undefined, pluginsOnly: boolean) {
  const mode = vertex !== undefined ? 'vertex' : selected === undefined ? 'all' : 'kinds';
  const entities = selected ?? (mode === 'all' ? [...manifest.kinds.keys()] : []);
  const scope = readFillTargets(manifest, { entities, vertex }, pluginsOnly);
  if (!scope.ok) throw new InvalidFillSelection(scope.message);
  const { order: kinds, entries } = scope.targets;
  const requested = entries.filter(entry => entry.reason === 'requested').map(entry => entry.kind);
  const targets: FillAdmission['targets'] = {
    mode, kinds, requested, pluginsOnly, ...(scope.targets.vertex === undefined ? {} : { vertex: scope.targets.vertex }),
  };
  return { targets, entries };
}

export function describeFillPlan(manifest: KindsManifest, folder: string, selected: readonly string[] | undefined,
  vertex: string | undefined, pluginsOnly: boolean, marks: readonly KindApplicability[], retries?: number,
): FillPlanView {
  const { targets, entries } = selectionOf(manifest, selected, vertex, pluginsOnly);
  return fillPlanView(manifest, folder, targets.kinds, targets.requested, entries, pluginsOnly, marks, { vertex: targets.vertex, retries });
}

export type ConfirmableFillPlan = FillPlanView & Pick<FillAdmission, 'planDigest' | 'executor'>;

/** Prepares both views from one selection and declaration plan. The digest excludes display text and counters. */
export function prepareFillAdmission(input: {
  readonly folder: string;
  readonly commit?: string;
  readonly manifest: KindsManifest;
  readonly selected?: readonly string[];
  readonly vertex?: string;
  readonly pluginsOnly: boolean;
  readonly executor: FillExecutorChoice;
  readonly reasoningUnavailable?: boolean;
  readonly settings: FillAdmissionSettings;
  readonly marks: readonly KindApplicability[];
}): { readonly admission: FillAdmission & { readonly steps: readonly FillStepDefinition[] }; readonly view: ConfirmableFillPlan } {
  const { folder, commit, manifest, selected, vertex, pluginsOnly, executor, settings, marks } = input;
  const { targets, entries } = selectionOf(manifest, selected, vertex, pluginsOnly);
  const { kinds, requested } = targets;
  const executable = planManifestFill(manifest, folder, kinds, true, requested, pluginsOnly);
  const wiring = { manifest, productFolder: folder, targets, expectedCodeRepositories: manifest.productIdentity?.repos.length ?? 1 };
  const refreshes = applicabilityRefreshes(wiring, executable);
  const declaration = captureDeclarationPlan(executable, refreshes);
  const definitions = pluginTurnStepPlan(wiring, executable, refreshes);
  const view = fillPlanView(manifest, folder, kinds, requested, entries, pluginsOnly, marks, { executable, stepDefinitions: definitions, retries: settings.retries, vertex: targets.vertex });
  const workflow = manifest.fill?.firstFill ?? engineFirstFillStages();
  const config = manifest.fill?.stages ?? { ok: true, file: manifest.file, stages: {}, lines: {} };
  assertPluginTurnsEnabled(executable.order, workflow, config);
  const locks = new Map((manifest.pluginLocks ?? []).map(entry => [entry.id, entry]));
  const producers = declaration.order.map(id => {
    const entry = locks.get(id);
    return entry === undefined ? { id } : { id, version: entry.version, closure: entry.closure, path: entry.path };
  });
  const { errors, skipped, ...schedule } = declaration;
  const repositories = [...(manifest.productIdentity?.repos ?? [])].sort((left, right) => byCodePoint(left.name, right.name));
  const reasoning = input.reasoningUnavailable === true ? { reasoningUnavailable: true } : {};
  const decision = {
    version: 1, folder, repositories, targets, executor, ...reasoning, settings, schedule, producers,
    applicabilityRules: [...new Set(kinds.flatMap(kind => [...applicabilityAncestors(manifest, kind)]))].sort(byCodePoint)
      .map(kind => [kind, manifest.kinds.get(kind)?.applicability ?? null]),
    stages: workflow.ok ? workflow.stages : [],
    stageConfiguration: config.ok ? config.stages : {},
    errors: errors.map(({ message: _message, ...error }) => error),
    skipped: skipped.map(({ reason: _reason, ...skip }) => skip),
    applicability: view.kinds.map(({kind, applicability}) => ({ kind, state: applicability.state })),
    prerequisites: kinds.map(kind => [kind, prerequisiteKinds(manifest, kind)]),
    runnable: view.units, needsAgent: view.needsAgent, added: view.added,
  };
  const planDigest = canonicalJsonDigest(JSON.parse(JSON.stringify(decision)));
  return { admission: { planDigest, ...(commit === undefined ? {} : { commit }), targets, executor, ...reasoning, settings, declaration, steps: definitions }, view: { ...view, steps: view.steps.map(step => step.executorType === 'agent' && executor.model !== null ? { ...step, model: executor.model } : step), planDigest, executor } };
}
