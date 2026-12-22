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

function workspacePlugin(options: WorkspaceOptions, install: (lookup: CatalogLookup) => () => void): Plugin {
  return {
    manifest: {
      id: "workspace",
      description: "Workspace creation, switching, and persisted plugin configuration",
      requires: [workspaceState.name],
      optional: [marketplaceCatalog.name],
      provides: [workspaceOperations.name],
    },
    setup(ctx) {
      if (!ctx.get(workspaceState)) throw new Error("Workspace state storage unavailable");
      const catalog = catalogLookup(ctx);
      ctx.effect(() => install(catalog));
      const operations = [...readOps(options.store), ...writeOps(options, catalog)];
      ctx.provide(workspaceOperations, Object.freeze({ owner: "workspace", prefix: "workspace", operations }));
    },
  };
}

export function createWorkspace(
  options: Omit<WorkspaceOptions, "store"> & {
    readonly stateFile: string;
    readonly storage: WorkspaceStateStore;
  },
) {
  const store = createWorkspaceStore(options.storage, options.stateFile);
  let catalog: CatalogLookup | undefined;
  return {
    plugin: workspacePlugin({ ...options, store }, (lookup) => {
      catalog = lookup;
      return () => {
        if (catalog === lookup) catalog = undefined;
      };
    }),
    lastWorkspaceId: () => store.lastWorkspaceId(),
    contentLanguage: (workspaceId: string) => (workspaceId ? store.get(workspaceId)?.contentLanguage : undefined),
    enabledPlugins: (id: string) => enabledPlugins(store, id, catalog),
  };
}
