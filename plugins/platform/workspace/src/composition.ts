import type { PluginContext } from "@madarch/plugin-api";
import { marketplaceCatalog, type MarketplaceCatalog } from "@madarch/contract-marketplace";
import type { CatalogItem as CatalogEntry, CatalogSnapshot as Catalog } from "@madarch/contract-marketplace";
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
  if (!template) throw new Error("Unknown workspace template");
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

function validateDependencies(
  next: ReadonlySet<string>,
  items: ReadonlyMap<string, CatalogEntry>,
  available: ReadonlySet<string>,
) {
  const usable = (id: string) => available.has(id) && items.get(id)?.builtin === true;
  for (const id of next) {
    for (const dependency of items.get(id)?.requires ?? []) {
      if (!next.has(dependency) || !usable(dependency))
        throw new Error(`Missing dependency: ${id} requires ${dependency}`);
    }
  }
}

function selectedTemplate(next: ReadonlySet<string>, template?: CatalogEntry, previous?: string) {
  if (template) return { template: template.id };
  return previous && !next.has(previous) ? { template: null } : {};
}

export function resolveComposition(
  catalog: Catalog,
  available: ReadonlySet<string>,
  current: readonly string[],
  update: UpdatePluginsInput,
  previousTemplate?: string,
): UpdatePluginsInput {
  const items = new Map([...catalog.plugins, ...catalog.templates].map((item) => [item.id, item]));
  const template = findTemplate(catalog, update.template);
  const previous = catalog.templates.find((item) => item.id === previousTemplate);
  const removed = removedPlugins(update, template, previous);
  const added = new Set([...(update.enable ?? []), ...(template ? templateMembers(template) : [])]);
  if (update.disable?.some((id) => added.has(id))) throw new Error("Cannot enable and disable the same plugin");
  const next = new Set([...current.filter((id) => !removed.has(id)), ...added]);
  validateAdded(added, items, available, template);
  validateDependencies(next, items, available);
  return { enable: [...next], disable: [...removed], ...selectedTemplate(next, template, previousTemplate) };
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

export function enabledPlugins(store: WorkspaceStore, id: string, catalog?: () => MarketplaceCatalog) {
  const record = id ? store.get(id) : undefined;
  if (!record) return undefined;
  try {
    return new Set(
      selectedPlugins(record, () => {
        if (!catalog) throw new Error("Marketplace catalog unavailable");
        return catalog().builtin().templates;
      }),
    );
  } catch {
    return new Set<string>();
  }
}
