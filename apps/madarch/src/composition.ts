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
  enabled: ReadonlySet<string>,
  extraEntityIds: readonly string[] = [],
): readonly string[] {
  const extra = extraEntityIds.flatMap((id) => (enabled.has(id) ? [`${id}.read`, `${id}.write`] : []));
  return [...new Set([...PLATFORM_PERMISSIONS, ...compositionPermissions(enabled), ...extra])];
}

export interface CompositionPolicy {
  readonly required: ReadonlyMap<string, { readonly en: string; readonly ru: string }>;
  readonly available: Set<string>;
  readonly defaults: Set<string>;
}

export interface CompositionOptions {
  readonly policy: CompositionPolicy;
  readonly fallbackPluginIds?: readonly string[];
  readonly workspaceId: () => string;
  readonly enabledPlugins: (workspaceId: string) => ReadonlySet<string> | undefined;
}

export interface CompositionResolver {
  enabledIds(workspaceId: string): ReadonlySet<string>;
  isEnabled(workspaceId: string, pluginId: string): boolean;
  registerProducerIds(ids: readonly string[]): void;
  registerOwners(owners: readonly string[]): void;
  registerPackEntities(ids: readonly string[]): void;
  readonly host: {
    permissions(workspaceId: string): readonly string[];
    operationVisibility(
      ownerIds: ReadonlyMap<string, string>,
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
  ownerIds: ReadonlyMap<string, string>,
  enabled: ReadonlySet<string>,
): (owner: string, name: string) => boolean {
  return (owner, name) => {
    const id = ownerIds.get(owner);
    if (!id) return true;
    if (name.includes(".translation.") && !enabled.has("translation")) return false;
    return enabled.has(id);
  };
}

function makeWebGates(workspaceId: () => string, isEnabled: (ws: string, id: string) => boolean) {
  return {
    isUiSlotEnabled: (slotOwner: string) => {
      const id = uiPluginIds.get(slotOwner);
      const ws = workspaceId();
      // Host screens have no workspace composition to restrict their slots.
      return !id || !ws || isEnabled(ws, id);
    },
    isMcpEnabled: () => isEnabled(workspaceId(), "mcp"),
    activeTemplate: (candidate: string | undefined) =>
      candidate && isEnabled(workspaceId(), candidate) ? candidate : undefined,
  };
}

export function createCompositionResolver(options: CompositionOptions): CompositionResolver {
  const { policy, fallbackPluginIds = [], workspaceId, enabledPlugins } = options;
  const fallback = new Set([...policy.required.keys(), ...policy.defaults, ...fallbackPluginIds]);
  const packEntityIds = new Set<string>();
  // Host scope has no persisted workspace selection. An explicit empty workspace
  // selection, unlike a missing record, must not inherit any defaults.
  const enabledIds = (ws: string) => (ws ? (enabledPlugins(ws) ?? fallback) : fallback);
  const isEnabled = (ws: string, id: string) => enabledIds(ws).has(id);
  const addDefaults = (ids: readonly string[]) => {
    for (const id of ids) {
      policy.available.add(id);
      policy.defaults.add(id);
      fallback.add(id);
    }
  };
  return {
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
      operationVisibility: (ownerIds, ws) => makeOperationVisibility(ownerIds, enabledIds(ws)),
    },
    web: makeWebGates(workspaceId, isEnabled),
  };
}
