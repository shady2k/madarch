import type {
  CatalogItem,
  CatalogSnapshot,
  ContractRef,
  DependentContracts,
  WorkspacePlugin,
} from "@madarch/contract-marketplace";

export interface PluginPolicy {
  readonly required?: ReadonlyMap<string, NonNullable<WorkspacePlugin["requiredReason"]>>;
  readonly defaults?: ReadonlySet<string>;
  readonly validateSelection?: (active: ReadonlySet<string>) => void;
  /** A storage provider can replace another only when the runtime says it is ready to serve data. */
  readonly storageReady?: (pluginId: string, contract: ContractRef) => boolean;
}

export interface ContractGraph {
  readonly items: ReadonlyMap<string, CatalogItem>;
  readonly requires: ReadonlyMap<string, readonly ContractRef[]>;
  readonly provides: ReadonlyMap<string, readonly ContractRef[]>;
  /** Provider IDs in catalog order for each contract name. */
  readonly providers: ReadonlyMap<string, readonly string[]>;
}

const refs = (value: readonly ContractRef[] | undefined): readonly ContractRef[] =>
  Object.freeze((value ?? []).map(({ name, version }) => Object.freeze({ name, version })));

export function contractGraph(catalog: CatalogSnapshot): ContractGraph {
  const items = new Map(
    [...catalog.plugins, ...catalog.templates].filter((item) => item.builtin).map((item) => [item.id, item]),
  );
  const requires = new Map<string, readonly ContractRef[]>();
  const provides = new Map<string, readonly ContractRef[]>();
  const providers = new Map<string, string[]>();
  for (const item of items.values()) {
    const declared = refs(item.provides);
    requires.set(item.id, refs(item.requires));
    provides.set(item.id, declared);
    if (item.kind === "template") continue;
    for (const contract of declared) {
      const ids = providers.get(contract.name) ?? [];
      if (!ids.includes(item.id)) ids.push(item.id);
      providers.set(contract.name, ids);
    }
  }
  return {
    items,
    requires,
    provides,
    providers: new Map([...providers].map(([name, ids]) => [name, Object.freeze(ids)])),
  };
}

export const contractLabel = (contract: ContractRef): string => `${contract.name}@${contract.version}`;

function versionParts(version: string): readonly [number, number, number] | undefined {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(version);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : undefined;
}

export function compatibleContract(provided: ContractRef, required: ContractRef): boolean {
  if (provided.name !== required.name) return false;
  const [p, r] = [versionParts(provided.version), versionParts(required.version)];
  return Boolean(p && r && p[0] === r[0] && (p[1] > r[1] || (p[1] === r[1] && p[2] >= r[2])));
}

export function providesContract(graph: ContractGraph, id: string, contract: ContractRef): boolean {
  return (graph.provides.get(id) ?? []).some((provided) => compatibleContract(provided, contract));
}

export function providersForContract(graph: ContractGraph, contract: ContractRef): readonly string[] {
  return (graph.providers.get(contract.name) ?? []).filter((id) => providesContract(graph, id, contract));
}

function requiresOf(graph: ContractGraph, id: string): readonly ContractRef[] {
  return graph.requires.get(id) ?? [];
}

export function readyFor(policy: PluginPolicy, id: string, contract: ContractRef): boolean {
  return contract.name !== "storage" || policy.storageReady?.(id, contract) === true;
}

function fulfilledBy(
  graph: ContractGraph,
  policy: PluginPolicy,
  active: ReadonlySet<string>,
  contract: ContractRef,
  except?: string,
): boolean {
  for (const id of active) {
    if (id === except) continue;
    if (providesContract(graph, id, contract) && readyFor(policy, id, contract)) return true;
  }
  return false;
}

function canSatisfyWithin(
  id: string,
  graph: ContractGraph,
  policy: PluginPolicy,
  candidates: ReadonlySet<string>,
  stack: ReadonlySet<string>,
  memo: Map<string, boolean>,
): boolean {
  if (memo.has(id)) return memo.get(id) as boolean;
  if (stack.has(id)) return true;
  let ok = true;
  const next = new Set([...stack, id]);
  for (const contract of requiresOf(graph, id)) {
    const providers = [...candidates].filter(
      (provider) =>
        provider !== id && providesContract(graph, provider, contract) && readyFor(policy, provider, contract),
    );
    if (
      !providers.length ||
      !providers.some((provider) => canSatisfyWithin(provider, graph, policy, candidates, next, memo))
    ) {
      ok = false;
      break;
    }
  }
  memo.set(id, ok);
  return ok;
}

function preferredRequiredProvider(
  current: string,
  contract: ContractRef,
  graph: ContractGraph,
  policy: PluginPolicy,
): string | undefined {
  const providers = providersForContract(graph, contract).filter(
    (candidate) => candidate !== current && readyFor(policy, candidate, contract),
  );
  return providers.find((candidate) => policy.defaults?.has(candidate)) ?? providers[0];
}

function activateRequiredDependencies(active: Set<string>, graph: ContractGraph, policy: PluginPolicy): void {
  const queue = [...(policy.required?.keys() ?? [])];
  const inspected = new Set<string>();
  while (queue.length) {
    const current = queue.shift() as string;
    if (inspected.has(current)) continue;
    inspected.add(current);
    for (const contract of requiresOf(graph, current)) {
      if (fulfilledBy(graph, policy, active, contract, current)) continue;
      const preferred = preferredRequiredProvider(current, contract, graph, policy);
      if (!preferred) continue;
      active.add(preferred);
      queue.push(preferred);
    }
  }
}

export function effectivePlugins(
  selected: readonly string[],
  disabled: ReadonlySet<string>,
  graph: ContractGraph,
  policy: PluginPolicy,
): Set<string> {
  const active = new Set([...selected, ...(policy.required?.keys() ?? [])]);
  // Required plugins stay active on legacy workspaces even if their dependencies were previously disabled.
  activateRequiredDependencies(active, graph, policy);
  // Defaults are not explicit selections. Do not turn on a new prerequisite in an existing workspace.
  const defaults = [...(policy.defaults ?? [])].filter((id) => !disabled.has(id));
  const candidates = new Set([...active, ...defaults]);
  const memo = new Map<string, boolean>();
  for (const id of defaults) {
    if (canSatisfyWithin(id, graph, policy, candidates, new Set(), memo)) active.add(id);
  }
  return active;
}

interface ClosureScope {
  readonly graph: ContractGraph;
  readonly policy: PluginPolicy;
  readonly active: ReadonlySet<string>;
  readonly available: ReadonlySet<string> | undefined;
  readonly blocked: ReadonlySet<string>;
}

function incompatibleVersions(graph: ContractGraph, contract: ContractRef): readonly string[] {
  const versions = (graph.providers.get(contract.name) ?? []).flatMap((id) =>
    (graph.provides.get(id) ?? [])
      .filter((provided) => provided.name === contract.name)
      .map((provided) => provided.version),
  );
  return [...new Set(versions)];
}

function requireProvider(current: string, contract: ContractRef, scope: ClosureScope): string {
  const { graph, policy, active, available, blocked } = scope;
  const providers = providersForContract(graph, contract).filter((provider) => provider !== current);
  const blockedProvider = providers.find((provider) => blocked.has(provider));
  const provider = providers.find(
    (candidate) =>
      !blocked.has(candidate) &&
      (!available || available.has(candidate) || active.has(candidate)) &&
      readyFor(policy, candidate, contract),
  );
  if (provider) return provider;
  if (blockedProvider)
    throw new Error(`Cannot disable ${blockedProvider}: ${current} requires contract ${contractLabel(contract)}`);
  const versions = incompatibleVersions(graph, contract);
  const suffix = versions.length ? ` (incompatible providers: ${versions.join(", ")})` : "";
  throw new Error(`Missing compatible contract ${contractLabel(contract)} required by ${current}${suffix}`);
}

function closureScope(
  graph: ContractGraph,
  policy: PluginPolicy,
  options: {
    readonly active?: ReadonlySet<string>;
    readonly available?: ReadonlySet<string>;
    readonly blocked?: ReadonlySet<string>;
  },
): ClosureScope {
  return {
    graph,
    policy,
    active: options.active ?? new Set<string>(),
    available: options.available,
    blocked: options.blocked ?? new Set<string>(),
  };
}

export function dependencyClosure(
  ids: Iterable<string>,
  graph: ContractGraph,
  policy: PluginPolicy,
  options: {
    readonly active?: ReadonlySet<string>;
    readonly available?: ReadonlySet<string>;
    readonly blocked?: ReadonlySet<string>;
  } = {},
): Set<string> {
  const result = new Set(ids);
  const scope = closureScope(graph, policy, options);
  const inspected = new Set<string>();
  const queue = [...result];
  while (queue.length) {
    const current = queue.shift() as string;
    if (inspected.has(current) || !graph.items.has(current)) continue;
    inspected.add(current);
    for (const contract of requiresOf(graph, current)) {
      if (fulfilledBy(graph, policy, new Set([...scope.active, ...result]), contract, current)) continue;
      const provider = requireProvider(current, contract, scope);
      result.add(provider);
      queue.push(provider);
    }
  }
  return result;
}

interface MissingContract {
  readonly dependent: string;
  readonly contract: ContractRef;
}

export function unmetContracts(
  ids: Iterable<string>,
  active: ReadonlySet<string>,
  graph: ContractGraph,
  policy: PluginPolicy,
): readonly MissingContract[] {
  const missing: MissingContract[] = [];
  for (const id of ids) {
    for (const contract of requiresOf(graph, id)) {
      if (!fulfilledBy(graph, policy, active, contract, id)) missing.push({ dependent: id, contract });
    }
  }
  return missing;
}

function category(item: CatalogItem): WorkspacePlugin["category"] {
  if (item.category === "entity") return "entities";
  if (
    ["fill", "source"].includes(item.category) ||
    item.id === "fill" ||
    item.id === "source-excerpt" ||
    item.id === "file-source"
  )
    return "fill-and-sources";
  if (["interface", "nav", "page", "renderer", "theme", "ui"].includes(item.category)) return "interface-and-pages";
  return "platform-and-storage";
}

function requiredPlan(
  id: string,
  graph: ContractGraph,
  policy: PluginPolicy,
  active: ReadonlySet<string>,
  available: ReadonlySet<string>,
): { readonly enables: readonly string[]; readonly missing: readonly ContractRef[] } {
  const extra = new Set<string>();
  const missing: ContractRef[] = [];
  const inspected = new Set<string>();
  const queue = [id];
  while (queue.length) {
    const current = queue.shift() as string;
    if (inspected.has(current)) continue;
    inspected.add(current);
    for (const contract of requiresOf(graph, current)) {
      if (fulfilledBy(graph, policy, new Set([...active, ...extra]), contract, current)) continue;
      const provider = providersForContract(graph, contract).find(
        (candidate) =>
          candidate !== current &&
          !extra.has(candidate) &&
          (available.has(candidate) || active.has(candidate)) &&
          readyFor(policy, candidate, contract),
      );
      if (!provider) {
        missing.push(contract);
        continue;
      }
      extra.add(provider);
      queue.push(provider);
    }
  }
  return { enables: [...extra], missing };
}

function hasReadyReplacement(
  graph: ContractGraph,
  policy: PluginPolicy,
  active: ReadonlySet<string>,
  provider: string,
  dependent: string,
  contract: ContractRef,
): boolean {
  return [...active].some(
    (other) =>
      other !== provider &&
      other !== dependent &&
      providesContract(graph, other, contract) &&
      readyFor(policy, other, contract),
  );
}

function dependentContractsFor(
  id: string,
  graph: ContractGraph,
  active: ReadonlySet<string>,
  policy: PluginPolicy,
): readonly DependentContracts[] {
  const dependentContracts: DependentContracts[] = [];
  for (const dependent of active) {
    if (dependent === id) continue;
    const contracts = requiresOf(graph, dependent).filter(
      (contract) =>
        providesContract(graph, id, contract) && !hasReadyReplacement(graph, policy, active, id, dependent, contract),
    );
    if (contracts.length) dependentContracts.push({ id: dependent, contracts: Object.freeze(contracts) });
  }
  return dependentContracts;
}

function pluginEntry(
  { category: catalogCategory, ...item }: CatalogItem,
  graph: ContractGraph,
  active: ReadonlySet<string>,
  available: ReadonlySet<string>,
  policy: PluginPolicy,
): WorkspacePlugin {
  const requiredReason = policy.required?.get(item.id);
  const plan = requiredPlan(item.id, graph, policy, active, available);
  const dependentContracts = dependentContractsFor(item.id, graph, active, policy);
  return {
    ...item,
    category: category({ ...item, category: catalogCategory }),
    available: Boolean(requiredReason) || (available.has(item.id) && plan.missing.length === 0),
    enabled: active.has(item.id),
    required: Boolean(requiredReason),
    ...(requiredReason ? { requiredReason } : {}),
    enables: plan.enables.filter((id) => id !== item.id && !active.has(id)),
    dependents: dependentContracts.map(({ id }) => id),
    ...(dependentContracts.length ? { dependentContracts } : {}),
  };
}

export function listPlugins(
  catalog: CatalogSnapshot,
  active: ReadonlySet<string>,
  available: ReadonlySet<string>,
  policy: PluginPolicy,
): readonly WorkspacePlugin[] {
  const graph = contractGraph(catalog);
  return catalog.plugins.map((item) => pluginEntry(item, graph, active, available, policy));
}
