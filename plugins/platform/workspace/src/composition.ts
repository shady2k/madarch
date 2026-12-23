import type { PluginContext } from "@madarch/plugin-api";
import { marketplaceCatalog, type MarketplaceCatalog } from "@madarch/contract-marketplace";
import type { CatalogItem as CatalogEntry, CatalogSnapshot as Catalog } from "@madarch/contract-marketplace";
import { dependencyClosure, dependencyIndex, effectivePlugins, type PluginPolicy } from "./plugin-policy.ts";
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
function expandAdded(added: Set<string>, blocked: ReadonlySet<string>, deps: ReturnType<typeof dependencyIndex>) {
  for (const id of dependencyClosure(added, deps)) {
    if (blocked.has(id)) throw new Error(`Cannot disable a plugin needed by this update: ${id}`);
    added.add(id);
  }
}
function validateRemaining(
  ids: ReadonlySet<string>,
  active: ReadonlySet<string>,
  blocked: ReadonlySet<string>,
  deps: ReturnType<typeof dependencyIndex>,
) {
  for (const id of ids)
    for (const dep of deps.get(id) ?? []) {
      if (blocked.has(dep) || (active.has(id) && !active.has(dep)))
        throw new Error(`Cannot disable ${dep}: required by ${id}`);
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
  const deps = dependencyIndex(catalog, policy);
  const requested = new Set(added);
  const disabled = new Set([...(current.disabledPlugins ?? []), ...blocked]);
  const before = effectivePlugins(current.plugins, new Set(current.disabledPlugins), deps, policy);
  expandAdded(added, blocked, deps);
  validateAdded(added, builtinItems(catalog), available, template);
  for (const id of added) disabled.delete(id);
  const explicit = keepExplicit(added, implicitDefaults(policy, before, removed), requested);
  const next = new Set([...current.plugins.filter((id) => !removed.has(id)), ...explicit]);
  const active = effectivePlugins([...next], disabled, deps, policy);
  const protectedIds = new Set([...active, ...[...before].filter((id) => !removed.has(id))]);
  validateRemaining(protectedIds, active, blocked, deps);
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
  return effectivePlugins(
    selectedPlugins(record, () => snapshot.templates),
    new Set(record.disabledPlugins),
    dependencyIndex(snapshot, policy),
    policy,
  );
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
