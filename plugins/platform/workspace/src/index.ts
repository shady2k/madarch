import { marketplaceCatalog } from "@madarch/contract-marketplace";
import { workspaceState, type WorkspaceStateStore } from "@madarch/contract-workspace-state";
import type { Plugin, ServiceToken } from "@madarch/plugin-api";
import type { OperationProvider } from "@madarch/contract-operations";
import { catalogLookup, enabledPlugins } from "./composition.ts";
import { readOps, writeOps, type WorkspaceOptions, type CatalogLookup } from "./operations.ts";
import { createWorkspaceStore } from "./store.ts";

export const workspaceOperations: ServiceToken<OperationProvider> = {
  name: "operations.provider.workspace",
  version: "1.0.0",
};

function workspacePlugin(
  options: WorkspaceOptions,
  bindStorage: (lookup: () => WorkspaceStateStore | undefined) => () => void,
  install: (lookup: CatalogLookup) => () => void,
): Plugin {
  return {
    manifest: {
      id: "workspace",
      description: "Workspace creation, switching, and persisted plugin configuration",
      requires: [workspaceState.name],
      optional: [marketplaceCatalog.name],
      provides: [workspaceOperations.name],
    },
    setup(ctx) {
      const state = () => (ctx.signal.aborted ? undefined : ctx.get(workspaceState));
      if (!state()) throw new Error("Workspace state storage unavailable");
      ctx.effect(() => bindStorage(state));
      const catalog = catalogLookup(ctx);
      ctx.effect(() => install(catalog));
      const operations = [...readOps(options, catalog), ...writeOps(options, catalog)];
      ctx.provide(workspaceOperations, Object.freeze({ owner: "workspace", prefix: "workspace", operations }));
    },
  };
}

export function createWorkspace(options: Omit<WorkspaceOptions, "store"> & { readonly stateFile: string }) {
  let storage: () => WorkspaceStateStore | undefined = () => undefined;
  const store = createWorkspaceStore(() => {
    const resolved = storage();
    if (!resolved) throw new Error("Workspace state storage unavailable");
    return resolved;
  }, options.stateFile);
  let catalog: CatalogLookup | undefined;
  return {
    plugin: workspacePlugin(
      { ...options, store },
      (lookup) => {
        storage = lookup;
        return () => {
          if (storage === lookup) storage = () => undefined;
        };
      },
      (lookup) => {
        catalog = lookup;
        return () => {
          if (catalog === lookup) catalog = undefined;
        };
      },
    ),
    template: (id: string) => (id ? store.get(id)?.template : undefined),
    lastWorkspaceId: () => store.lastWorkspaceId(),
    contentLanguage: (workspaceId: string) => (workspaceId ? store.get(workspaceId)?.contentLanguage : undefined),
    enabledPlugins: (id: string) => enabledPlugins(store, id, catalog, options.policy ?? {}),
  };
}
