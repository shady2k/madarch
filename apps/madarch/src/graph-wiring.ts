import { storedSourceConnection, storedSourceConnectionId, storedSourceConnectionKey } from "@madarch/contract-source";
import type { FillPlanEvent } from "@madarch/contract-fill";
import { hasAutomationTopicInterest } from "@madarch/plugin-automation-storage";
import { readOptionalWorkspaceSettings } from "@madarch/plugin-workspace-storage";
import { storageGrant } from "@madarch/plugin-postgres";
import { graph, GRAPH_EVENTS, graphStorage } from "@madarch/contract-graph";
import { platformEvents, queue, type ManifestEvent } from "@madarch/contract-queue";
import { eventLog } from "@madarch/contract-event-log";
import type { ServiceToken } from "@madarch/plugin-api";
import {
  operationWriteTransaction,
  type RuleAuthority,
  operationRegistry,
  operations,
  scopedOperations,
} from "@madarch/contract-operations";
import { translation } from "@madarch/plugin-translation";
import { operationReceipts } from "@madarch/contract-operation-receipt";
import { createPostgresOperationReceipts } from "@madarch/plugin-operation-receipts";
import { automationWiring, resolveAutomationHost } from "./automation.ts";
import { createContractValidator } from "@madarch/plugin-contract-validator";
import { createOperations } from "@madarch/plugin-operations";
import { createCompositionResolver, type CompositionResolver } from "./composition.ts";
import { loadDomainPackArtifacts, resolveConfiguredDomainPacks } from "./domain-packs.ts";
import type { CompiledDomainPackArtifact, LoadedDomainPack } from "@madarch/entity-runtime";
import { buildStartWiring } from "./start-flow.ts";
import { createGraph } from "@madarch/plugin-graph";
import { createGraphOperations, graphOperations, progressiveReadToolSchemas } from "@madarch/plugin-graph-operations";
import { createPostgresGraphStorage } from "@madarch/plugin-graph-storage";
import { createMemoryGraphStorage } from "@madarch/plugin-graph-memory";
import { compileEntityModel, presetPluginIds, presets, wireEntityPlugins } from "./entities.ts";
import { runtimePluginPolicy } from "./plugin-policy.ts";
import { AsyncLocalStorage } from "node:async_hooks";
import { buildFillWiring } from "./fill.ts";
import type { Host } from "./host.ts";

const DETERMINISTIC_EXTRACTOR_IDS = new Set(["repo", "markdown", "db-schema"]);
const deterministicImportScope = new AsyncLocalStorage<string>();
export const runDeterministic = <T>(producerId: string, fn: () => Promise<T>): Promise<T> =>
  DETERMINISTIC_EXTRACTOR_IDS.has(producerId) ? deterministicImportScope.run(producerId, fn) : fn();
const isDetImportAudit = (audit: NonNullable<import("@madarch/contract-operations").OperationContext["audit"]>) =>
  (audit.actor.kind === "user" || audit.actor.kind === "system") &&
  audit.via !== "cli" &&
  audit.via !== "mcp" &&
  audit.via !== "webhook" &&
  !audit.via.startsWith("automation:");
const isAutomationAudit = (audit: NonNullable<import("@madarch/contract-operations").OperationContext["audit"]>) =>
  audit.actor.kind === "automation" || audit.via.startsWith("automation:");
const deterministicAudit = (audit: NonNullable<import("@madarch/contract-operations").OperationContext["audit"]>) =>
  isAutomationAudit(audit)
    ? {
        ...audit,
        actor: { id: "system", kind: "system" as const, name: "System" },
        via: "system" as const,
        causedBy: audit.causedBy ?? {
          eventId: audit.runId ?? "fill.run",
          actor: audit.actor,
          via: audit.via,
        },
      }
    : audit;
const isTrustedDeterministicAudit = (
  audit: import("@madarch/contract-operations").OperationContext["audit"],
): audit is NonNullable<import("@madarch/contract-operations").OperationContext["audit"]> => {
  const producerId = deterministicImportScope.getStore();
  return Boolean(
    audit &&
    producerId &&
    DETERMINISTIC_EXTRACTOR_IDS.has(producerId) &&
    (isAutomationAudit(audit) || isDetImportAudit(audit)),
  );
};
export const resolveScope = (
  ctx: Pick<
    import("@madarch/contract-operations").OperationContext,
    "workspaceId" | "principal" | "revision" | "audit" | "eventPurpose"
  >,
) => {
  const trusted = isTrustedDeterministicAudit(ctx.audit);
  const audit = trusted ? deterministicAudit(ctx.audit) : ctx.audit;
  return {
    graphId: ctx.workspaceId,
    ...(ctx.eventPurpose && { eventPurpose: ctx.eventPurpose }),
    ...(audit && { audit }),
    ...(trusted ? { trustedDeterministicImport: true } : {}),
    subject: ctx.principal.id,
    revision: ctx.revision,
  };
};

function storageWiring(
  isPg: boolean,
  translationEnabled: (
    tx: Parameters<typeof readOptionalWorkspaceSettings>[0],
    workspaceId: string,
  ) => Promise<boolean>,
  isEventRegistered?: (topic: string) => boolean,
  live = false,
) {
  if (!isPg) {
    return {
      plugins: [createMemoryGraphStorage()],
      grants: { "graph-storage-memory": { read: [], provide: [graphStorage] } },
      opReads: [] as ServiceToken<object>[],
    };
  }
  const receipts = createPostgresOperationReceipts();
  const graphPlugin = createPostgresGraphStorage(true, isEventRegistered, live, (tx, delivery) =>
    delivery.subscriptionId === "automation.event"
      ? hasAutomationTopicInterest(tx, delivery.event.workspaceId, delivery.event.topic)
      : translationEnabled(tx, delivery.event.workspaceId),
  );
  return {
    plugins: [graphPlugin, receipts],
    grants: {
      "graph-storage-postgres": {
        read: [storageGrant, queue, ...(live ? [platformEvents] : [])],
        provide: graphPlugin.manifest.provides,
      },
      "operation-receipts-postgres": { read: [eventLog], provide: receipts.manifest.provides },
    },
    opReads: [operationReceipts],
  };
}
function buildGraphOps(
  host: Host,
  model: ReturnType<typeof compileEntityModel>,
  eventCatalog?: (workspaceId?: string) => readonly ManifestEvent[],
) {
  const baseOps = { resolveScope, onAccessChange: (listener: () => void) => host.subscribe(listener) };
  return [
    createGraphOperations({
      ...baseOps,
      atomicWrites: true,
      ownerPrefixes: model.prefixes,
      evidenceReferenceFields: (entityType) => model.entityReferencePolicy({ entityType }).referenceFields,
    }),
    createGraphOperations({
      ...baseOps,
      mode: "events",
      translation,
      ownerPrefixes: model.prefixes,
      ...(eventCatalog ? { eventCatalog } : {}),
    }),
  ] as const;
}
const fillMetadata = (
  { producerIds, fillSource, progressSink }: ReturnType<typeof buildFillWiring>,
  entityPrefixes: readonly string[],
) => ({
  entityPrefixes,
  producerIds,
  fillSource,
  ...(progressSink ? { fillProgress: progressSink } : {}),
});

function buildWorkspaceEntityWiring(
  start: ReturnType<typeof buildStartWiring>,
  domainPacks: readonly LoadedDomainPack[],
  model: ReturnType<typeof compileEntityModel>,
) {
  const idPrefixes = ({ workspaceId }: { readonly workspaceId: string }) => start.workspace.idPrefixes(workspaceId);
  const packOpts = { resolveScope, now: () => new Date().toISOString(), idPrefixes };
  const base = wireEntityPlugins({ resolveScope, pageSize: 200, now: packOpts.now, idPrefixes });
  const packPlugins = domainPacks.flatMap((pack) => pack.plugins(packOpts));
  const providers = [...model.providers, ...base.providers.filter(({ prefix }) => !model.prefixes.includes(prefix))];
  const packGrants = Object.fromEntries(
    packPlugins.map(({ manifest }) => [
      manifest.id,
      { read: [...manifest.requires, ...(manifest.optional ?? [])], provide: manifest.provides },
    ]),
  );
  return {
    plugins: [...base.plugins, ...packPlugins],
    providers,
    grants: { ...base.grants, ...packGrants },
    opReads: providers.map(({ token }) => token),
  };
}
const translatesFor =
  (start: ReturnType<typeof buildStartWiring>) =>
  async (tx: Parameters<typeof readOptionalWorkspaceSettings>[0], ws: string): Promise<boolean> => {
    const record = await readOptionalWorkspaceSettings(tx, ws, "share");
    if (!record?.translationLanguages?.length) return false;
    return start.workspace.enabledPluginsForRecord(record).has("translation");
  };
const entityGraph = (model: ReturnType<typeof compileEntityModel>, enabled: (ws: string, id: string) => boolean) =>
  createGraph(
    Object.assign(
      (
        type: string | undefined,
        from: string | undefined,
        to: string | undefined,
        scope: ReturnType<typeof resolveScope>,
      ) => model.allowsWorkspaceEntityRelation(type, from, to, (id) => enabled(scope.graphId, id)),
      {
        acyclicGroup: model.entityAcyclicGroup,
      },
    ),
    model.entityReferencePolicy,
  );

export function fillConnectionStore(
  sources: ReturnType<typeof buildStartWiring>["workspace"]["sources"],
): Parameters<typeof buildFillWiring>[2] {
  return {
    list: (workspace) =>
      sources.list(workspace).flatMap((raw) => {
        const item = storedSourceConnection.safeParse(raw);
        return item.success ? [item.data] : [];
      }),
    findKey: (workspace, id) =>
      sources
        .list(workspace)
        .map((raw) => storedSourceConnectionKey.safeParse(raw))
        .find((item) => item.success && item.data.id === id)?.data,
    append: (workspace, source) => sources.update(workspace, (items) => [...items, source]),
    remove: (workspace, id) =>
      sources.update(workspace, (items) =>
        items.filter((raw) => {
          const key = storedSourceConnectionId.safeParse(raw);
          return !key.success || key.data.id !== id;
        }),
      ),
  };
}

function graphFill(
  start: ReturnType<typeof buildStartWiring>,
  enabled: (ws: string, id: string) => boolean,
  live: boolean,
) {
  return buildFillWiring(
    process.env,
    start.stateDir,
    fillConnectionStore(start.workspace.sources),
    progressiveReadToolSchemas(),
    start.workspace.contentLanguage,
    enabled,
    live,
    new Map(),
    runDeterministic,
  );
}

function buildGraphWiring(
  host: Host,
  mode: "memory" | "postgres",
  start: ReturnType<typeof buildStartWiring>,
  enabled: (ws: string, id: string) => boolean,
  domainPacks: readonly LoadedDomainPack[],
  model: ReturnType<typeof compileEntityModel>,
  eventCatalog?: (workspaceId?: string) => readonly ManifestEvent[],
  isEventRegistered?: (topic: string) => boolean,
  live = false,
) {
  const { plugins, providers, grants, opReads } = buildWorkspaceEntityWiring(start, domainPacks, model);
  const fill = graphFill(start, enabled, live);
  const sw = storageWiring(mode === "postgres", translatesFor(start), isEventRegistered, live);
  const [gOps, evOps] = buildGraphOps(host, model, eventCatalog);
  return {
    plugins: [...sw.plugins, entityGraph(model, enabled), gOps, evOps, ...plugins, ...fill.plugins],
    providers: [{ token: graphOperations, owner: "graph-operations", prefix: "graph" }, ...providers],
    grants: {
      ...sw.grants,
      "system.graph": { read: [graphStorage], provide: [{ ...graph, extensions: GRAPH_EVENTS }] },
      "graph-operations": { read: [graph], provide: [graphOperations, operationWriteTransaction] },
      "events-operations": { read: [graph, operationRegistry, translation], provide: [], observeLogs: true },
      ...grants,
      ...fill.grants,
    },
    ...fillMetadata(fill, model.prefixes),
    opReads: [...sw.opReads, graphOperations, ...opReads],
  };
}

const EMPTY_WIRING = {
  plugins: [],
  providers: [],
  grants: {},
  opReads: [],
  entityPrefixes: [] as readonly string[],
  producerIds: [] as string[],
  fillSource: { connected: true, sourceRootConfigured: false },
  fillProgress: undefined as Map<string, (event: FillPlanEvent) => Promise<void>> | undefined,
};
export function restoreWorkspace(host: Host, workspace: ReturnType<typeof buildStartWiring>["workspace"]): void {
  if (!host.current().workspaceId && !process.env.MADARCH_HOST_ACCESS?.trim())
    host.setWorkspace(workspace.lastWorkspaceId() ?? "");
}

function mergeAutomation(
  graph: ReturnType<typeof buildGraphWiring> | typeof EMPTY_WIRING,
  auto: ReturnType<typeof automationWiring>,
) {
  return {
    ...graph,
    plugins: [...graph.plugins, ...auto.plugins],
    grants: { ...graph.grants, ...auto.grants },
    opReads: [...graph.opReads, ...auto.opReads],
  };
}
function operationsProvided(registration: boolean, scoped: boolean) {
  return [operations, ...(registration ? [operationRegistry] : []), ...(scoped ? [scopedOperations] : [])];
}

const resolveRuleHost = (host: Host, pg: boolean, override?: (binding: RuleAuthority) => Host | undefined) =>
  override ?? (pg ? (binding: RuleAuthority) => resolveAutomationHost(host, binding) : undefined);
type WiringOptions = {
  admitSelection?: (ids: ReadonlySet<string>) => void;
  authProvider?: ProviderBinding;
  worker?: boolean;
  ruleHost?: (binding: RuleAuthority) => Host | undefined;
  startup?: Parameters<typeof createOperations>[0]["startup"];
  onReceipt?: Parameters<typeof createOperations>[0]["onReceipt"];
  builtinCatalog?: NonNullable<Parameters<typeof buildStartWiring>[3]>["builtinCatalog"];
  initializeWorkspace?: () => Promise<void>;
  onBeforeDeleteWorkspace?: NonNullable<Parameters<typeof buildStartWiring>[3]>["onBeforeDeleteWorkspace"];
  onDeleteWorkspace?: (workspaceId: string, signal: AbortSignal) => void | Promise<void>;
  eventRegistry?: () => readonly ManifestEvent[];
  domainPacks?: readonly CompiledDomainPackArtifact[];
};
function operationPluginIds(providers: readonly { owner: string }[], graph: boolean, pg: boolean) {
  const ids = new Map(providers.map(({ owner }) => [owner, owner === "graph-operations" ? "graph" : owner]));
  if (graph) {
    ids.set("events-operations", "graph");
    ids.set("fill", "fill");
    ids.set("file-source", "file-source");
    ids.set("source", "source-excerpt");
    ids.set("translation", "translation");
  }
  if (pg) ids.set("automation-operations", "automation-operations");
  return ids;
}
type RuntimePolicy = ReturnType<typeof runtimePluginPolicy>;
function registerGraphIds(
  composition: CompositionResolver,
  graph: ReturnType<typeof buildGraphWiring> | typeof EMPTY_WIRING,
) {
  composition.registerProducerIds(graph.producerIds);
  composition.registerOwners(graph.providers.map(({ owner }) => owner));
}
const buildStartOpts = (mode: "none" | "memory" | "postgres", policy: RuntimePolicy, options: WiringOptions) => ({
  builtinCatalog: options.builtinCatalog,
  initializeWorkspace: options.initializeWorkspace,
  onBeforeDeleteWorkspace: options.onBeforeDeleteWorkspace,
  onDeleteWorkspace: options.onDeleteWorkspace,
  policy,
  postgres: mode === "postgres",
});
function validatePresets(model: ReturnType<typeof compileEntityModel> | undefined) {
  for (const preset of presets.values()) model?.validateSelection(new Set(preset.pluginIds));
}

function prepareWorkspace(
  host: Host,
  mode: "none" | "memory" | "postgres",
  policy: RuntimePolicy,
  options: WiringOptions,
) {
  const loadedPacks =
    mode === "none" ? [] : loadDomainPackArtifacts(options.domainPacks ?? resolveConfiguredDomainPacks(process.env));
  const model = mode === "none" ? undefined : compileEntityModel(loadedPacks);
  const startOpts = buildStartOpts(mode, policy, options);
  validatePresets(model);
  const validateSelection = options.admitSelection ?? model?.validateSelection;
  const start = buildStartWiring(host, process.env, policy.available, {
    ...startOpts,
    policy: { ...startOpts.policy, ...(validateSelection && { validateSelection }) },
    validateEntitySelection: validateSelection,
  });
  return { start, model, loadedPacks };
}
function composeWorkspace(
  host: Host,
  mode: "none" | "memory" | "postgres",
  serve: boolean,
  policy: RuntimePolicy,
  options: WiringOptions,
  eventCatalog?: (workspaceId?: string) => readonly ManifestEvent[],
  isEventRegistered?: (topic: string) => boolean,
) {
  const { start, model, loadedPacks } = prepareWorkspace(host, mode, policy, options);
  const { enabledPlugins } = start;
  const composition = createCompositionResolver({
    policy,
    fallbackPluginIds:
      !serve && mode !== "none"
        ? ["graph", ...presetPluginIds(process.env.MADARCH_TEMPLATE, process.env.MADARCH_SEED)]
        : [],
    workspaceId: () => host.current().workspaceId,
    enabledPlugins,
  });
  host.setComposition?.(
    (ws) => composition.enabledIds(ws),
    (ws) => composition.host.permissions(ws),
  );
  const pluginEnabled = (ws: string, id: string) => composition.isEnabled(ws, id);
  const live = Boolean(options.eventRegistry);
  const graph =
    mode === "none" || !model
      ? EMPTY_WIRING
      : buildGraphWiring(host, mode, start, pluginEnabled, loadedPacks, model, eventCatalog, isEventRegistered, live);
  registerGraphIds(composition, graph);
  composition.registerPackEntities(loadedPacks.flatMap((pack) => pack.entities.map((entry) => entry.id)));
  return { start, graph, pluginEnabled, enabledPlugins, composition, model };
}
const EMPTY_EVENTS: readonly ManifestEvent[] = Object.freeze([]);
function enabledEventCatalog(
  host: Host,
  pluginEnabled: (ws: string, id: string) => boolean,
  events: readonly ManifestEvent[],
  workspaceId?: string,
) {
  const ws = workspaceId ?? host.current().workspaceId;
  return events.filter((item) => !ws || pluginEnabled(ws, item.owner === "system.graph" ? "graph" : item.owner));
}
function makeEventAccessors(
  host: Host,
  getEnabled: () => (ws: string, id: string) => boolean,
  eventRegistry?: () => readonly ManifestEvent[],
) {
  const topicSets = new WeakMap<readonly ManifestEvent[], ReadonlySet<string>>();
  const topicSetFor = (events: readonly ManifestEvent[]): ReadonlySet<string> => {
    let set = topicSets.get(events);
    if (!set) {
      set = new Set(events.map((item) => item.topic));
      topicSets.set(events, set);
    }
    return set;
  };
  const events = eventRegistry ?? (() => EMPTY_EVENTS);
  const catalog = (workspaceId?: string) => enabledEventCatalog(host, getEnabled(), events(), workspaceId);
  const isRegistered = (topic: string) => topicSetFor(events()).has(topic);
  // Keep the labels of stored events after their emitting plugin is disabled.
  const presentationCatalog = () => {
    const enabled = new Set(catalog().map(({ topic }) => topic));
    return events().map((event) => (enabled.has(event.topic) ? event : { ...event, triggerable: false }));
  };
  return { catalog, presentationCatalog, isRegistered };
}
function createRuntimeOps(
  host: Host,
  graphMode: "none" | "memory" | "postgres",
  options: WiringOptions,
  composition: CompositionResolver,
  providers: readonly { owner: string }[],
  opProviders: NonNullable<Parameters<typeof createOperations>[0]["providers"]>,
  ruleHost: ((binding: RuleAuthority) => Host | undefined) | undefined,
) {
  const allowRegistration = graphMode !== "none";
  const ids = operationPluginIds(providers, allowRegistration, graphMode === "postgres");
  const validator = createContractValidator({
    mode: process.env.MADARCH_CONTRACT_MODE === "strict" ? "strict" : "boundary",
  });
  const ops = createOperations({
    host,
    validator,
    ...(options.startup !== undefined ? { startup: options.startup } : {}),
    providers: opProviders,
    allowRegistration,
    ...(graphMode === "postgres" ? { receiptSinkToken: operationReceipts } : {}),
    ...(options.onReceipt !== undefined ? { onReceipt: options.onReceipt } : {}),
    ...(ruleHost !== undefined ? { ruleHost } : {}),
    providerAvailability: (id) => composition.host.operationVisibility(ids, id),
  });
  return { ops, validator, opProvides: operationsProvided(allowRegistration, Boolean(ruleHost)) };
}
type ProviderBinding = NonNullable<Parameters<typeof createOperations>[0]["providers"]>[number];
const operationProviders = (
  graph: readonly ProviderBinding[],
  start: readonly ProviderBinding[],
  automation: readonly ProviderBinding[],
  auth?: ProviderBinding,
) => [...graph, ...start, ...automation, ...(auth ? [auth] : [])];

function composeAutomation(
  host: Host,
  graphMode: "none" | "memory" | "postgres",
  serve: boolean,
  options: WiringOptions,
  composed: ReturnType<typeof composeWorkspace>,
  eventCatalog: (workspaceId?: string) => readonly ManifestEvent[],
) {
  const { graph, pluginEnabled } = composed;
  const wf = (id: string) =>
    [...presets.values()].flatMap((preset) => (pluginEnabled(id, preset.id) ? preset.workflows : []));
  return automationWiring(
    host,
    graphMode === "postgres",
    options.worker ?? serve,
    graph.entityPrefixes,
    wf,
    pluginEnabled,
    eventCatalog,
    graph.fillSource,
    options.eventRegistry
      ? { eventRegistry: options.eventRegistry, compile: createContractValidator().compile }
      : undefined,
    graph.fillProgress,
    (id) => Promise.resolve(composed.start.workspace.translationLanguages(id)),
  );
}

function finalizeWiring(
  host: Host,
  graphMode: "none" | "memory" | "postgres",
  serve: boolean,
  options: WiringOptions,
  composed: ReturnType<typeof composeWorkspace>,
  eventCatalog: (workspaceId?: string) => readonly ManifestEvent[],
) {
  const { start, graph, pluginEnabled, composition } = composed;
  const isPg = graphMode === "postgres";
  const auto = composeAutomation(host, graphMode, serve, options, composed, eventCatalog);
  const ruleHost = resolveRuleHost(host, isPg, options.ruleHost);
  const g = mergeAutomation(graph, auto);
  const p = operationProviders(g.providers, start.providers, auto.providers, options.authProvider);
  return {
    g,
    start,
    ...createRuntimeOps(host, graphMode, options, composition, g.providers, p, ruleHost),
    pluginEnabled,
    composition,
    validateEntitySelection: composed.model?.validateSelection,
  };
}
export function buildRuntimeWiring(
  host: Host,
  graphMode: "none" | "memory" | "postgres",
  serve: boolean,
  options: WiringOptions = {},
) {
  const policy = runtimePluginPolicy(graphMode, serve);
  const enabledRef: { fn?: (ws: string, id: string) => boolean } = {};
  const ev = makeEventAccessors(host, () => enabledRef.fn ?? (() => false), options.eventRegistry);
  const composed = composeWorkspace(host, graphMode, serve, policy, options, ev.presentationCatalog, ev.isRegistered);
  enabledRef.fn = composed.pluginEnabled;
  return finalizeWiring(host, graphMode, serve, options, composed, ev.catalog);
}
