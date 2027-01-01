import { marketplaceCatalog } from "@madarch/contract-marketplace";
import {
  workspaceState,
  type RawWorkspaceRecord,
  type WorkspaceDiskState,
  type WorkspaceStateStore,
} from "@madarch/contract-workspace-state";
import type { Plugin, ServiceToken } from "@madarch/plugin-api";
import type { OperationProvider } from "@madarch/contract-operations";
import { catalogLookup, enabledPlugins, recordPlugins } from "./composition.ts";
import { readOps, writeOps, type WorkspaceOptions, type CatalogLookup } from "./operations.ts";
import { createWorkspaceStore, freezeRecord, type WorkspaceMigration } from "./store.ts";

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
      version: "0.1.0",
      id: "workspace",
      requires: [workspaceState],
      optional: [marketplaceCatalog],
      provides: [workspaceOperations],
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

function resolveRecordPlugins(
  raw: RawWorkspaceRecord,
  catalog: CatalogLookup | undefined,
  policy: WorkspaceOptions["policy"],
) {
  const record = freezeRecord(raw, false);
  try {
    if (!catalog) throw new Error("Marketplace catalog unavailable");
    return recordPlugins(record, catalog().builtin(), policy ?? {});
  } catch {
    return new Set(policy?.required?.keys());
  }
}

export function createWorkspace(
  options: Omit<WorkspaceOptions, "store"> & {
    readonly stateFile: string;
    readonly migrate?: WorkspaceMigration;
  },
) {
  let storage: () => WorkspaceStateStore | undefined = () => undefined;
  const store = createWorkspaceStore(
    () => {
      const resolved = storage();
      if (!resolved) throw new Error("Workspace state storage unavailable");
      return resolved;
    },
    options.stateFile,
    undefined,
    options.migrate,
  );
  let catalog: CatalogLookup | undefined;
  return {
    sources: workspaceSources(
      storageAccessor(() => storage()),
      options.stateFile,
    ),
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
    translationLanguages: (id: string) => store.get(id)?.translationLanguages ?? [],
    idPrefixes: (workspaceId: string) => (workspaceId ? store.get(workspaceId)?.idPrefixes : undefined),
    enabledPlugins: (id: string) => enabledPlugins(store, id, catalog, options.policy ?? {}),
    enabledPluginsForRecord: (raw: RawWorkspaceRecord) =>
      resolveRecordPlugins(options.migrate?.(raw) ?? raw, catalog, options.policy),
  };
}

function storageAccessor(lookup: () => WorkspaceStateStore | undefined) {
  return () => {
    const current = lookup();
    if (!current) throw new Error("Workspace state storage unavailable");
    return current;
  };
}
type SourceMap = NonNullable<WorkspaceDiskState["sources"]>;
type SourceList = SourceMap[string];
function workspaceSources(storage: () => WorkspaceStateStore, stateFile: string) {
  const items = (all: SourceMap | undefined, id: string) => (all && Object.hasOwn(all, id) ? (all[id] ?? []) : []);
  return {
    list: (id: string) => items(storage().read(stateFile).sources, id),
    update(id: string, change: (sources: SourceList) => SourceList) {
      const current = storage();
      const apply = (state: ReturnType<WorkspaceStateStore["read"]>) => {
        if (!state.workspaces.some((item) => item.id === id)) throw new Error("Workspace not found");
        state.sources = { ...state.sources, [id]: change(items(state.sources, id)) };
      };
      if (current.transactAsync) return current.transactAsync(stateFile, apply);
      current.transact(stateFile, apply);
      return Promise.resolve();
    },
  };
}
