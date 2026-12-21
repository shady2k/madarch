import { parseEmpty, parseCreate, parseOpen, parseUpdatePlugins, parseUpdateSettings } from "./input.ts";
import type { Plugin, ServiceToken } from "@madarch/plugin-api";
import type { OperationProvider, OperationSpec } from "@madarch/contract-operations";
import { resolveComposition, selectedPlugins, type WorkspaceCatalog } from "./composition.ts";
import { createWorkspaceStore, type WorkspaceRecord, type WorkspaceStore } from "./store.ts";

export const workspaceOperations: ServiceToken<OperationProvider> = {
  name: "operations.provider.workspace",
  version: "1.0.0",
};

interface WorkspaceOptions {
  readonly store: WorkspaceStore;
  readonly catalog: WorkspaceCatalog;
  readonly available: ReadonlySet<string>;
  readonly onActiveChange?: (workspace: WorkspaceRecord) => void;
}

function readOps(store: WorkspaceStore): readonly OperationSpec[] {
  return [
    {
      name: "workspace.list",
      description: "List workspaces and the last opened workspace id",
      permission: "workspace.read",
      scope: "app",
      mode: "read",
      inputSchema: { parse: parseEmpty },
      handler: () => Promise.resolve({ activeWorkspaceId: store.lastWorkspaceId(), workspaces: store.list() }),
    },
    {
      name: "workspace.current",
      description: "Return the currently open workspace or null",
      permission: "workspace.read",
      scope: "app",
      mode: "read",
      inputSchema: { parse: parseEmpty },
      handler: (_input, ctx) =>
        Promise.resolve({ workspace: ctx.workspaceId ? (store.get(ctx.workspaceId) ?? null) : null }),
    },
  ];
}

function createOp({ store, catalog, available, onActiveChange }: WorkspaceOptions): OperationSpec {
  return {
    name: "workspace.create",
    description: "Create a workspace, remember it on disk, and open it",
    permission: "workspace.write",
    scope: "app",
    mode: "write",
    inputSchema: { parse: parseCreate },
    inputDescription: "Object with name and optional id, template, contentLanguage, plugins",
    inputExample: { name: "My Space", template: "dev-workspace", contentLanguage: "en" },
    handler: async (input, ctx) => {
      const request = input as ReturnType<typeof parseCreate>;
      const selection =
        request.template || request.plugins?.length
          ? resolveComposition(await catalog.catalog(ctx.signal), available, [], {
              ...(request.template ? { template: request.template } : {}),
              ...(request.plugins ? { enable: request.plugins } : {}),
            })
          : { enable: [] };
      ctx.signal.throwIfAborted();
      const record = store.create({ ...request, plugins: selection.enable ?? [] });
      onActiveChange?.(record);
      return { outcome: "committed" as const, value: record };
    },
  };
}

function openOp({ store, catalog, onActiveChange }: WorkspaceOptions): OperationSpec {
  return {
    name: "workspace.open",
    description: "Open an existing workspace and remember it as last opened",
    permission: "workspace.write",
    scope: "app",
    mode: "write",
    inputSchema: { parse: parseOpen },
    inputDescription: "Object with workspaceId",
    inputExample: { workspaceId: "my-space" },
    handler: async (input, ctx) => {
      await catalog.catalog(ctx.signal);
      ctx.signal.throwIfAborted();
      const record = store.open((input as ReturnType<typeof parseOpen>).workspaceId);
      onActiveChange?.(record);
      return { outcome: "committed" as const, value: record };
    },
  };
}

function updatePluginsOp({ store, catalog, available, onActiveChange }: WorkspaceOptions): OperationSpec {
  return {
    name: "workspace.update-plugins",
    description: "Enable or disable plugins and template in the current workspace",
    permission: "workspace.write",
    scope: "workspace",
    mode: "write",
    inputSchema: { parse: parseUpdatePlugins },
    handler: async (input, ctx) => {
      const snapshot = await catalog.catalog(ctx.signal);
      ctx.signal.throwIfAborted();
      const record = store.updatePlugins(ctx.workspaceId, (current) =>
        resolveComposition(
          snapshot,
          available,
          selectedPlugins(current, catalog),
          input as ReturnType<typeof parseUpdatePlugins>,
          current.template,
        ),
      );
      onActiveChange?.(record);
      return { outcome: "committed" as const, value: record };
    },
  };
}

function updateSettingsOp({ store, onActiveChange }: WorkspaceOptions): OperationSpec {
  return {
    name: "workspace.update-settings",
    description: "Update settings such as contentLanguage for the current workspace",
    permission: "workspace.write",
    scope: "workspace",
    mode: "write",
    inputSchema: { parse: parseUpdateSettings },
    inputDescription: "Object with contentLanguage (BCP 47 tag)",
    inputExample: { contentLanguage: "en" },
    handler: (input, ctx) => {
      ctx.signal.throwIfAborted();
      const record = store.updateSettings(ctx.workspaceId, input as ReturnType<typeof parseUpdateSettings>);
      onActiveChange?.(record);
      return Promise.resolve({ outcome: "committed" as const, value: record });
    },
  };
}

const writeOps = (options: WorkspaceOptions): readonly OperationSpec[] => [
  createOp(options),
  openOp(options),
  updatePluginsOp(options),
  updateSettingsOp(options),
];

function workspacePlugin(options: WorkspaceOptions): Plugin {
  return {
    manifest: {
      id: "workspace",
      description: "Workspace creation, switching, and persisted plugin configuration",
      requires: [],
      provides: [workspaceOperations.name],
    },
    setup(ctx) {
      const operations = [...readOps(options.store), ...writeOps(options)];
      ctx.provide(workspaceOperations, Object.freeze({ owner: "workspace", prefix: "workspace", operations }));
    },
  };
}

export function createWorkspace(options: Omit<WorkspaceOptions, "store"> & { readonly stateFile: string }) {
  const store = createWorkspaceStore(options.stateFile);
  return {
    plugin: workspacePlugin({ ...options, store }),
    lastWorkspaceId: () => store.lastWorkspaceId(),
    contentLanguage: (workspaceId: string) => (workspaceId ? store.get(workspaceId)?.contentLanguage : undefined),
    enabledPlugins: (workspaceId: string) => {
      const record = workspaceId ? store.get(workspaceId) : undefined;
      return record ? new Set(selectedPlugins(record, options.catalog)) : undefined;
    },
  };
}
