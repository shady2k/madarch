import type { UpdatePluginsInput, WorkspaceRecord } from "./store.ts";

interface CatalogEntry {
  readonly id: string;
  readonly builtin: boolean;
  readonly plugins?: readonly string[];
  readonly requires?: readonly string[];
}

type Catalog = { templates: readonly CatalogEntry[]; plugins: readonly CatalogEntry[] };
export interface WorkspaceCatalog {
  catalog(signal: AbortSignal): Promise<Catalog>;
  builtin(): Pick<Catalog, "templates">;
}

function templateMembers(template: CatalogEntry): readonly string[] {
  return [...(template.plugins ?? []), template.id];
}

export function selectedPlugins(record: WorkspaceRecord, catalog: WorkspaceCatalog): readonly string[] {
  if (record.compositionVersion === 1 || !record.template) return record.plugins;
  const template = catalog.builtin().templates.find((item) => item.id === record.template);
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
