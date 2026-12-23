import { parseEmpty, parseCreate, parseOpen, parseUpdatePlugins, parseUpdateSettings } from "./input.ts";
import type { MarketplaceCatalog } from "@madarch/contract-marketplace";
import type { OperationSpec } from "@madarch/contract-operations";
import { readCatalog, resolveComposition, selectedPlugins } from "./composition.ts";
import type { WorkspaceRecord, WorkspaceStore } from "./store.ts";

export interface WorkspaceOptions {
  readonly store: WorkspaceStore;
  readonly available: ReadonlySet<string>;
  readonly onActiveChange?: (workspace: WorkspaceRecord) => void | Promise<void>;
}

export function readOps(store: WorkspaceStore): readonly OperationSpec[] {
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
    {
      name: "workspace.translation-settings",
      description: "Read the source language and configured translation languages of the current workspace",
      permission: "workspace.read",
      scope: "workspace",
      mode: "read",
      inputSchema: { parse: parseEmpty },
      handler: (_input, ctx) => {
        const record = store.get(ctx.workspaceId);
        if (!record) throw new Error("Workspace not found");
        return Promise.resolve({
          contentLanguage: record.contentLanguage,
          translationLanguages: [...record.translationLanguages],
        });
      },
    },
  ];
}

export type CatalogLookup = () => MarketplaceCatalog;

function createOp({ store, available, onActiveChange }: WorkspaceOptions, catalog: CatalogLookup): OperationSpec {
  return {
    name: "workspace.create",
    description: "Create a workspace, remember it on disk, and open it",
    permission: "workspace.write",
    scope: "app",
    mode: "write",
    inputSchema: { parse: parseCreate },
    inputDescription: "Object with name and optional id, template, contentLanguage, translationLanguages, plugins",
    inputExample: { name: "My Space", template: "dev-workspace", contentLanguage: "en", translationLanguages: ["ru"] },
    handler: async (input, ctx) => {
      const request = input as ReturnType<typeof parseCreate>;
      const create = async (selection: { enable?: readonly string[] }) => {
        ctx.signal.throwIfAborted();
        const record = store.create({ ...request, plugins: selection.enable ?? [] });
        await onActiveChange?.(record);
        return { outcome: "committed" as const, value: record };
      };
      if (!request.template && !request.plugins?.length) return create({});
      return readCatalog(catalog, ctx.signal, (snapshot) =>
        create(
          resolveComposition(snapshot, available, [], {
            ...(request.template ? { template: request.template } : {}),
            ...(request.plugins ? { enable: request.plugins } : {}),
          }),
        ),
      );
    },
  };
}

function openOp({ store, onActiveChange }: WorkspaceOptions, catalog: CatalogLookup): OperationSpec {
  return {
    name: "workspace.open",
    description: "Open an existing workspace and remember it as last opened",
    permission: "workspace.write",
    scope: "app",
    mode: "write",
    inputSchema: { parse: parseOpen },
    inputDescription: "Object with workspaceId",
    inputExample: { workspaceId: "my-space" },
    handler: (input, ctx) =>
      readCatalog(catalog, ctx.signal, async () => {
        const record = store.open((input as ReturnType<typeof parseOpen>).workspaceId);
        await onActiveChange?.(record);
        return { outcome: "committed" as const, value: record };
      }),
  };
}

function updatePluginsOp(
  { store, available, onActiveChange }: WorkspaceOptions,
  catalog: CatalogLookup,
): OperationSpec {
  return {
    name: "workspace.update-plugins",
    description: "Enable or disable plugins and template in the current workspace",
    permission: "workspace.write",
    scope: "workspace",
    mode: "write",
    inputSchema: { parse: parseUpdatePlugins },
    handler: (input, ctx) =>
      readCatalog(catalog, ctx.signal, async (snapshot) => {
        const record = store.updatePlugins(ctx.workspaceId, (current) =>
          resolveComposition(
            snapshot,
            available,
            selectedPlugins(current, () => snapshot.templates.filter((item) => item.builtin)),
            input as ReturnType<typeof parseUpdatePlugins>,
            current.template,
          ),
        );
        await onActiveChange?.(record);
        return { outcome: "committed" as const, value: record };
      }),
  };
}

function updateSettingsOp({ store, onActiveChange }: WorkspaceOptions): OperationSpec {
  return {
    name: "workspace.update-settings",
    description: "Update the source language and configured translation languages for the current workspace",
    permission: "workspace.write",
    scope: "workspace",
    mode: "write",
    inputSchema: { parse: parseUpdateSettings },
    inputDescription: "Object with contentLanguage (BCP 47 tag), translationLanguages (BCP 47 tag list), or both",
    inputExample: { contentLanguage: "en", translationLanguages: ["ru"] },
    async handler(input, ctx) {
      ctx.signal.throwIfAborted();
      const record = store.updateSettings(ctx.workspaceId, input as ReturnType<typeof parseUpdateSettings>);
      await onActiveChange?.(record);
      return { outcome: "committed" as const, value: record };
    },
  };
}

export const writeOps = (options: WorkspaceOptions, catalog: CatalogLookup): readonly OperationSpec[] => [
  createOp(options, catalog),
  openOp(options, catalog),
  updatePluginsOp(options, catalog),
  updateSettingsOp(options),
];
