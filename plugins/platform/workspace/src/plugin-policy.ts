import type { CatalogItem, CatalogSnapshot, WorkspacePlugin } from "@madarch/contract-marketplace";

export interface PluginPolicy {
  readonly required?: ReadonlyMap<string, NonNullable<WorkspacePlugin["requiredReason"]>>;
  readonly defaults?: ReadonlySet<string>;
  readonly dependencies?: ReadonlyMap<string, readonly string[]>;
}

export function dependencyIndex(catalog: CatalogSnapshot, policy: PluginPolicy) {
  return new Map(
    [...catalog.plugins, ...catalog.templates]
      .filter((item) => item.builtin)
      .map((item) => [item.id, [...new Set([...(item.requires ?? []), ...(policy.dependencies?.get(item.id) ?? [])])]]),
  );
}

export function dependencyClosure(ids: Iterable<string>, dependencies: ReturnType<typeof dependencyIndex>) {
  const result = new Set(ids);
  for (const id of result) for (const dependency of dependencies.get(id) ?? []) result.add(dependency);
  return result;
}

function category(item: CatalogItem): WorkspacePlugin["category"] {
  if (item.category === "entity") return "entities";
  if (["fill", "source"].includes(item.category) || item.id === "fill" || item.id === "source-excerpt")
    return "fill-and-sources";
  if (["interface", "nav", "page", "renderer", "theme", "ui"].includes(item.category)) return "interface-and-pages";
  return "platform-and-storage";
}

export function effectivePlugins(
  selected: readonly string[],
  disabled: ReadonlySet<string>,
  dependencies: ReturnType<typeof dependencyIndex>,
  policy: PluginPolicy,
) {
  const active = new Set([...selected, ...(policy.required?.keys() ?? [])]);
  // Defaults are not explicit selections. Do not turn on a new prerequisite in an existing workspace.
  const defaults = [...(policy.defaults ?? [])].filter((id) => !disabled.has(id));
  const candidates = new Set([...active, ...defaults]);
  for (const id of defaults) {
    if ([...dependencyClosure(dependencies.get(id) ?? [], dependencies)].every((dep) => candidates.has(dep)))
      active.add(id);
  }
  return active;
}

export function listPlugins(
  catalog: CatalogSnapshot,
  active: ReadonlySet<string>,
  available: ReadonlySet<string>,
  policy: PluginPolicy,
): readonly WorkspacePlugin[] {
  const dependencies = dependencyIndex(catalog, policy);
  const organized = new Map([...dependencies].map(([id, deps]) => [id, dependencyClosure(deps, dependencies)]));
  return catalog.plugins.map(({ category: catalogCategory, ...item }) => {
    const requiredReason = policy.required?.get(item.id);
    const reachable = organized.get(item.id);
    const enables = [...(reachable ?? [])].filter((id) => id !== item.id && !active.has(id));
    return {
      ...item,
      category: category({ ...item, category: catalogCategory }),
      available: Boolean(requiredReason) || (available.has(item.id) && enables.every((id) => available.has(id))),
      enabled: active.has(item.id),
      required: Boolean(requiredReason),
      ...(requiredReason ? { requiredReason } : {}),
      enables,
      dependents: [...active].filter((id) => id !== item.id && organized.get(id)?.has(item.id)),
    };
  });
}
