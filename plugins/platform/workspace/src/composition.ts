import type { PluginContext } from "@madarch/plugin-api";
import { marketplaceCatalog, type MarketplaceCatalog } from "@madarch/contract-marketplace";
import type {
  CatalogItem as CatalogEntry,
  CatalogSnapshot as Catalog,
  ContractRef,
} from "@madarch/contract-marketplace";
import {
  contractGraph,
  contractLabel,
  dependencyClosure,
  effectivePlugins,
  providersForContract,
  providesContract,
  readyFor,
  unmetContracts,
  type ContractGraph,
  type PluginPolicy,
} from "./plugin-policy.ts";
import type { UpdatePluginsInput, WorkspaceRecord, WorkspaceStore } from "./store.ts";

function templateMembers(template: CatalogEntry): readonly string[] {
  return [...(template.plugins ?? []), template.id];
}

export function selectedPlugins(record: WorkspaceRecord, templates: () => Catalog["templates"]): readonly string[] {
  if (record.compositionVersion === 1 || !record.template) return record.plugins;
  const template = templates().find((item) => item.id === record.template);
  if (!template || (record.plugins.length && !record.plugins.includes(template.id))) return record.plugins;
  return [...new Set([...record.plugins, ...templateMembers(template)])];
}

function findTemplate(catalog: Catalog, id: string | null | undefined): CatalogEntry | undefined {
  if (!id) return undefined;
  const template = catalog.templates.find((item) => item.id === id);
  if (!template?.builtin) throw new Error("Unknown workspace template");
  return template;
}

function removedPlugins(update: UpdatePluginsInput, template: CatalogEntry | undefined, previous?: CatalogEntry) {
  const removed = new Set(update.disable);
  if (template && previous && previous.id !== template.id) {
    for (const id of templateMembers(previous)) removed.add(id);
  }
  return removed;
}

function validateAdded(
  added: ReadonlySet<string>,
  items: ReadonlyMap<string, CatalogEntry>,
  available: ReadonlySet<string>,
  template?: CatalogEntry,
) {
  for (const id of added) {
    const item = items.get(id);
    if (!item?.builtin || !available.has(id)) throw new Error(`Plugin is unavailable: ${id}`);
    if (item.plugins && id !== template?.id) throw new Error("Select templates through the template field");
  }
}

function selectedTemplate(next: ReadonlySet<string>, template?: CatalogEntry, previous?: string) {
  if (template) return { template: template.id };
  return previous && !next.has(previous) ? { template: null } : {};
}

type Selection = Readonly<{ catalog: Catalog; available: ReadonlySet<string>; policy?: PluginPolicy | undefined }>;
type Previous = Readonly<{
  plugins: readonly string[];
  template?: string | undefined;
  disabledPlugins?: readonly string[] | undefined;
}>;
function expandAdded(
  added: Set<string>,
  blocked: ReadonlySet<string>,
  graph: ContractGraph,
  policy: PluginPolicy,
  context: { active: ReadonlySet<string>; available: ReadonlySet<string> },
) {
  const resolved = dependencyClosure(added, graph, policy, { ...context, blocked });
  for (const id of resolved) {
    if (blocked.has(id)) throw new Error(`Cannot disable a plugin needed by this update: ${id}`);
    added.add(id);
  }
}
function validateStorageReplacement(
  id: string,
  contract: ContractRef,
  ids: ReadonlySet<string>,
  active: ReadonlySet<string>,
  graph: ContractGraph,
  policy: PluginPolicy,
) {
  const replacement = providersForContract(graph, contract).some(
    (provider) => provider !== id && active.has(provider) && readyFor(policy, provider, contract),
  );
  if (replacement) return;
  const boundary = unmetContracts(ids, active, graph, policy).find((missing) => missing.contract.name === "storage");
  const detail = boundary
    ? `${boundary.dependent} requires contract ${contractLabel(boundary.contract)}`
    : `no ready storage provider remains for ${contractLabel(contract)}`;
  throw new Error(`Cannot disable last storage provider ${id}: ${detail}`);
}

function validateRemaining(
  ids: ReadonlySet<string>,
  active: ReadonlySet<string>,
  withdrawn: ReadonlySet<string>,
  before: ReadonlySet<string>,
  graph: ContractGraph,
  policy: PluginPolicy,
) {
  for (const id of withdrawn) {
    if (!before.has(id)) continue;
    for (const contract of graph.provides.get(id) ?? []) {
      if (contract.name === "storage") validateStorageReplacement(id, contract, ids, active, graph, policy);
    }
  }
  for (const { dependent, contract } of unmetContracts(ids, active, graph, policy)) {
    const provider = [...withdrawn].find((id) => providesContract(graph, id, contract));
    if (provider)
      throw new Error(`Cannot disable ${provider}: ${dependent} requires contract ${contractLabel(contract)}`);
    throw new Error(`Cannot disable: ${dependent} requires contract ${contractLabel(contract)}`);
  }
}

function builtinItems(catalog: Catalog) {
  return new Map(
    [...catalog.plugins, ...catalog.templates].filter((item) => item.builtin).map((item) => [item.id, item]),
  );
}
function selectionPlan(catalog: Catalog, policy: PluginPolicy, current: Previous, update: UpdatePluginsInput) {
  const template = findTemplate(catalog, update.template);
  const before = catalog.templates.find((item) => item.id === current.template);
  const removed = removedPlugins(update, template, before);
  const added = new Set([...(update.enable ?? []), ...(template ? templateMembers(template) : [])]);
  const blocked = new Set(update.disable);
  for (const id of blocked) if (policy.required?.has(id)) throw new Error(`Cannot disable a required plugin: ${id}`);
  return { template, removed, added, blocked };
}
function keepExplicit(added: Set<string>, implicit: ReadonlySet<string>, requested: ReadonlySet<string>) {
  return [...added].filter((id) => requested.has(id) || !implicit.has(id));
}
function implicitDefaults(policy: PluginPolicy, before: ReadonlySet<string>, removed: ReadonlySet<string>) {
  return new Set([...(policy.defaults ?? [])].filter((id) => before.has(id) && !removed.has(id)));
}
export function resolveComposition(
  { catalog, available, policy = {} }: Selection,
  current: Previous,
  update: UpdatePluginsInput,
): UpdatePluginsInput {
  const { template, removed, added, blocked } = selectionPlan(catalog, policy, current, update);
  const graph = contractGraph(catalog);
  const requested = new Set(added);
  const disabled = new Set([...(current.disabledPlugins ?? []), ...blocked]);
  const before = effectivePlugins(current.plugins, new Set(current.disabledPlugins), graph, policy);
  expandAdded(added, blocked, graph, policy, { active: before, available });
  validateAdded(added, builtinItems(catalog), available, template);
  for (const id of added) disabled.delete(id);
  const explicit = keepExplicit(added, implicitDefaults(policy, before, removed), requested);
  const next = new Set([...current.plugins.filter((id) => !removed.has(id)), ...explicit]);
  const active = effectivePlugins([...next], disabled, graph, policy);
  const protectedIds = new Set([...active, ...[...before].filter((id) => !removed.has(id))]);
  // Do not let activateRequiredDependencies mask an explicit request to disable a required plugin dependency.
  const validationActive = new Set([...active].filter((id) => !blocked.has(id)));
  validateRemaining(protectedIds, validationActive, new Set([...blocked, ...removed]), before, graph, policy);
  policy.validateSelection?.(active);
  return {
    enable: [...next],
    disable: [...removed],
    disabledPlugins: [...disabled],
    ...selectedTemplate(next, template, current.template),
  };
}

export function catalogLookup(ctx: PluginContext): () => MarketplaceCatalog {
  return () => {
    ctx.signal.throwIfAborted();
    const service = ctx.get(marketplaceCatalog);
    if (!service) throw new Error("Marketplace catalog unavailable");
    return service;
  };
}

export async function readCatalog<T>(
  lookup: () => MarketplaceCatalog,
  signal: AbortSignal,
  apply: (result: Catalog) => T,
): Promise<T> {
  const service = lookup();
  const result = await service.catalog(signal);
  signal.throwIfAborted();
  if (lookup() !== service) throw new Error("Marketplace catalog changed. Retry the request.");
  return apply(result);
}

export function recordPlugins(record: WorkspaceRecord, snapshot: Catalog, policy: PluginPolicy) {
  const graph = contractGraph(snapshot);
  const active = effectivePlugins(
    selectedPlugins(record, () => snapshot.templates),
    new Set(record.disabledPlugins),
    graph,
    policy,
  );
  // Keep legacy selections repairable without exposing operations whose owners are inactive.
  for (;;) {
    const missing = unmetContracts(active, active, graph, policy).filter(({ contract }) =>
      contract.name.startsWith("entity."),
    );
    if (missing.length === 0) return active;
    for (const { dependent } of missing) active.delete(dependent);
  }
}

export function enabledPlugins(
  store: WorkspaceStore,
  id: string,
  catalog: (() => MarketplaceCatalog) | undefined,
  policy: PluginPolicy,
) {
  const record = id ? store.get(id) : undefined;
  if (!record) return undefined;
  try {
    if (!catalog) throw new Error("Marketplace catalog unavailable");
    return recordPlugins(record, catalog().builtin(), policy);
  } catch {
    return new Set(policy.required?.keys());
  }
}
