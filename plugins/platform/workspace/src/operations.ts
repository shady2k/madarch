import { parseEmpty, parseCreate, parseOpen, parseUpdatePlugins, parseUpdateSettings } from "./input.ts";
import {
  createSchema,
  emptySchema,
  openSchema,
  updatePluginsSchema,
  updateSettingsSchema,
} from "./workspace.operation-schemas.ts";
import type { MarketplaceCatalog } from "@madarch/contract-marketplace";
import type { OperationSpec } from "@madarch/contract-operations";
import { readCatalog, resolveComposition, selectedPlugins } from "./composition.ts";
import type { WorkspaceRecord, WorkspaceStore } from "./store.ts";

export interface WorkspaceOptions {
  readonly store: WorkspaceStore;
  readonly available: ReadonlySet<string>;
  readonly onActiveChange?: (workspace: WorkspaceRecord) => void | Promise<void>;
}

function translationSettingsOp(store: WorkspaceStore): OperationSpec {
  return {
    name: "workspace.translation-settings",
    description: "Read the source language and configured translation languages of the current workspace",
    permission: "workspace.read",
    scope: "workspace",
    mode: "read",
    inputSchema: emptySchema,
    handler: (input, ctx) => {
      parseEmpty(input);
      const record = store.get(ctx.workspaceId);
      if (!record) throw new Error("Workspace not found");
      return Promise.resolve({
        contentLanguage: record.contentLanguage,
        translationLanguages: [...record.translationLanguages],
      });
    },
  };
}

export function readOps(store: WorkspaceStore): readonly OperationSpec[] {
  return [
    {
      name: "workspace.list",
      description: "List workspaces and the last opened workspace id",
      permission: "workspace.read",
      scope: "app",
      mode: "read",
      inputSchema: emptySchema,
      handler: (input) => {
        parseEmpty(input);
        return Promise.resolve({ activeWorkspaceId: store.lastWorkspaceId(), workspaces: store.list() });
      },
    },
    {
      name: "workspace.current",
      description: "Return the currently open workspace or null",
      permission: "workspace.read",
      scope: "app",
      mode: "read",
      inputSchema: emptySchema,
      handler: (input, ctx) => {
        parseEmpty(input);
        return Promise.resolve({ workspace: ctx.workspaceId ? (store.get(ctx.workspaceId) ?? null) : null });
      },
    },
    translationSettingsOp(store),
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
    inputSchema: createSchema,
    validate: (input) => {
      parseCreate(input);
      return true;
    },
    inputDescription: "Object with name and optional id, template, contentLanguage, plugins",
    inputExample: { name: "My Space", template: "dev-workspace", contentLanguage: "en" },
    handler: async (input, ctx) => {
      const request = parseCreate(input);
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
    inputSchema: openSchema,
    validate: (input) => {
      parseOpen(input);
      return true;
    },
    inputDescription: "Object with workspaceId",
    inputExample: { workspaceId: "my-space" },
    handler: (input, ctx) =>
      readCatalog(catalog, ctx.signal, async () => {
        const record = store.open(parseOpen(input).workspaceId);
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
    inputSchema: updatePluginsSchema,
    validate: (input) => {
      parseUpdatePlugins(input);
      return true;
    },
    handler: (input, ctx) =>
      readCatalog(catalog, ctx.signal, async (snapshot) => {
        const record = store.updatePlugins(ctx.workspaceId, (current) =>
          resolveComposition(
            snapshot,
            available,
            selectedPlugins(current, () => snapshot.templates.filter((item) => item.builtin)),
            parseUpdatePlugins(input),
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
    inputSchema: updateSettingsSchema,
    validate: (input) => {
      parseUpdateSettings(input);
      return true;
    },
    inputDescription: "Object with contentLanguage (BCP 47 tag), translationLanguages (BCP 47 tag list), or both",
    inputExample: { contentLanguage: "en", translationLanguages: ["ru"] },
    async handler(input, ctx) {
      ctx.signal.throwIfAborted();
      const record = store.updateSettings(ctx.workspaceId, parseUpdateSettings(input));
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
