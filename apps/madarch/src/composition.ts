import { compositionPermissions } from "./entities.ts";
import { uiPluginIds } from "./web-plugins.ts";

export const PLATFORM_PERMISSIONS = [
  "workspace.read",
  "workspace.write",
  "auth.manage",
  "marketplace.read",
  "marketplace.write",
  "graph.read",
  "events.audit.read",
  "graph.apply",
  "graph.write",
  "block.read",
  "block.write",
  "automation.read",
  "automation.write",
  "fill.read",
  "fill.write",
  "translation.write",
] as const;

export function resolveHostPermissions(
  enabled: ReadonlySet<string> | undefined,
  extraEntityIds: readonly string[] = [],
): readonly string[] {
  const extra = extraEntityIds.flatMap((id) => (!enabled || enabled.has(id) ? [`${id}.read`, `${id}.write`] : []));
  return [...new Set([...PLATFORM_PERMISSIONS, ...compositionPermissions(enabled), ...extra])];
}

export interface CompositionPolicy {
  readonly required: ReadonlyMap<string, { readonly en: string; readonly ru: string }>;
  readonly available: Set<string>;
  readonly defaults: Set<string>;
}

export interface CompositionOptions {
  readonly policy: CompositionPolicy;
  readonly serve: boolean;
  readonly workspaceId: () => string;
  readonly enabledPlugins: (workspaceId: string) => ReadonlySet<string> | undefined;
}

export interface CompositionResolver {
  readonly baseline: ReadonlySet<string>;
  enabledIds(workspaceId: string): ReadonlySet<string> | undefined;
  isEnabled(workspaceId: string, pluginId: string): boolean;
  registerProducerIds(ids: readonly string[]): void;
  registerOwners(owners: readonly string[]): void;
  registerPackEntities(ids: readonly string[]): void;
  readonly host: {
    permissions(workspaceId: string): readonly string[];
    operationVisibility(
      ownerIds: ReadonlyMap<string, string>,
      legacyOwners: ReadonlySet<string>,
      workspaceId: string,
    ): (owner: string, name: string) => boolean;
  };
  readonly web: {
    isUiSlotEnabled(slotOwner: string): boolean;
    isMcpEnabled(): boolean;
    activeTemplate(candidate: string | undefined): string | undefined;
  };
}

function makeOperationVisibility(
  policy: CompositionPolicy,
  ownerIds: ReadonlyMap<string, string>,
  legacyOwners: ReadonlySet<string>,
  enabled: ReadonlySet<string> | undefined,
): (owner: string, name: string) => boolean {
  return (owner, name) => {
    const id = ownerIds.get(owner);
    if (!id) return true;
    if (!enabled) return policy.defaults.has(id) || legacyOwners.has(owner);
    if (name.includes(".translation.") && !enabled.has("translation")) return false;
    return enabled.has(id);
  };
}

function makeWebGates(workspaceId: () => string, isEnabled: (ws: string, id: string) => boolean) {
  return {
    isUiSlotEnabled: (slotOwner: string) => {
      const id = uiPluginIds.get(slotOwner);
      const ws = workspaceId();
      return !id || !ws || isEnabled(ws, id);
    },
    isMcpEnabled: () => isEnabled(workspaceId(), "mcp"),
    activeTemplate: (candidate: string | undefined) =>
      candidate && isEnabled(workspaceId(), candidate) ? candidate : undefined,
  };
}

export function createCompositionResolver(options: CompositionOptions): CompositionResolver {
  const { policy, serve, workspaceId, enabledPlugins } = options;
  const baseline = new Set([...policy.required.keys(), ...policy.defaults]);
  const packEntityIds = new Set<string>();
  const enabledIds = (ws: string) => enabledPlugins(ws) ?? (serve ? baseline : undefined);
  const isEnabled = (ws: string, id: string) =>
    enabledPlugins(ws)?.has(id) ?? (policy.required.has(id) || policy.defaults.has(id));
  const addDefaults = (ids: readonly string[]) => {
    for (const id of ids) {
      policy.available.add(id);
      policy.defaults.add(id);
      baseline.add(id);
    }
  };
  return {
    baseline,
    enabledIds,
    isEnabled,
    registerProducerIds: addDefaults,
    registerOwners: (owners) => {
      for (const owner of owners) policy.available.add(owner === "graph-operations" ? "graph" : owner);
    },
    registerPackEntities: (ids) => {
      for (const id of ids) packEntityIds.add(id);
      addDefaults(ids);
    },
    host: {
      permissions: (ws) => resolveHostPermissions(enabledIds(ws), [...packEntityIds]),
      operationVisibility: (ownerIds, legacyOwners, ws) =>
        makeOperationVisibility(policy, ownerIds, legacyOwners, enabledPlugins(ws)),
    },
    web: makeWebGates(workspaceId, isEnabled),
  };
}
