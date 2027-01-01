import {
  workspaceCreateOperation,
  workspaceCurrentOperation,
  workspaceDeleteOperation,
  workspaceListOperation,
  workspaceOpenOperation,
  workspaceRenameOperation,
  workspaceUpdateSettingsOperation,
} from "@madarch/contract-workspace-state";
import { parseCreate, parseDelete, parseOpen, parseRename, parseUpdatePlugins, parseUpdateSettings } from "./input.ts";
import {
  createSchema,
  emptySchema,
  deleteSchema,
  openSchema,
  renameSchema,
  updatePluginsSchema,
  updateSettingsSchema,
} from "./workspace.operation-schemas.ts";
import type { MarketplaceCatalog } from "@madarch/contract-marketplace";
import type { OperationSpec } from "@madarch/contract-operations";
import { readCatalog, recordPlugins, resolveComposition, selectedPlugins } from "./composition.ts";
import { listPlugins, type PluginPolicy } from "./plugin-policy.ts";
import { navigationOps, type NavigationOptions } from "./navigation.ts";
import type { WorkspaceRecord } from "./store.ts";

export interface WorkspaceOptions extends NavigationOptions {
  readonly policy?: PluginPolicy;
  readonly available: ReadonlySet<string>;
  readonly onActiveChange?: (workspace: WorkspaceRecord) => void | Promise<void>;
  readonly onActiveClear?: () => void | Promise<void>;
  readonly onDelete?: (workspaceId: string, signal: AbortSignal) => void | Promise<void>;
}

const WS_LOC = {
  list: { en: { title: "List workspaces" }, ru: { title: "Список пространств" } },
  current: { en: { title: "Current workspace" }, ru: { title: "Текущее пространство" } },
  trSettings: { en: { title: "Read translation settings" }, ru: { title: "Настройки перевода" } },
};
const readOp = (
  name: string,
  description: string,
  locales: NonNullable<OperationSpec["locales"]>,
  scope: "app" | "workspace",
  handler: OperationSpec["handler"],
): OperationSpec => ({
  name,
  description,
  locales,
  permission: "workspace.read",
  scope,
  mode: "read",
  inputSchema: emptySchema,
  optionalInput: true,
  handler,
});
function pluginsOp({ store, available, policy = {} }: WorkspaceOptions, catalog: CatalogLookup) {
  return readOp(
    "workspace.plugins",
    "List built-in plugins and their availability in the current workspace",
    {
      en: { title: "List workspace plugins" },
      ru: { title: "Список плагинов пространства" },
    },
    "workspace",
    (_input, ctx) => {
      ctx.signal.throwIfAborted();
      const record = store.get(ctx.workspaceId);
      if (!record) throw new Error("Workspace not found");
      const snapshot = catalog().builtin();
      return Promise.resolve({
        plugins: listPlugins(snapshot, recordPlugins(record, snapshot, policy), available, policy),
      });
    },
  );
}
export function readOps(options: WorkspaceOptions, catalog: CatalogLookup): readonly OperationSpec[] {
  const { store } = options;
  return [
    pluginsOp(options, catalog),
    navigationOps(options).read,
    readOp(workspaceListOperation.name, "List workspaces and the last opened workspace id", WS_LOC.list, "app", () =>
      Promise.resolve({ activeWorkspaceId: store.lastWorkspaceId(), workspaces: store.list() }),
    ),
    readOp(
      workspaceCurrentOperation.name,
      "Return the currently open workspace or null",
      WS_LOC.current,
      "app",
      (_i, ctx) => Promise.resolve({ workspace: ctx.workspaceId ? (store.get(ctx.workspaceId) ?? null) : null }),
    ),
    readOp(
      "workspace.translation-settings",
      "Read the source language and configured translation languages of the current workspace",
      WS_LOC.trSettings,
      "workspace",
      (_input, ctx) => {
        const record = store.get(ctx.workspaceId);
        if (!record) throw new Error("Workspace not found");
        return Promise.resolve({
          contentLanguage: record.contentLanguage,
          translationLanguages: [...record.translationLanguages],
        });
      },
    ),
  ];
}

export type CatalogLookup = () => MarketplaceCatalog;

function createSelection(request: ReturnType<typeof parseCreate>) {
  return {
    ...(request.template ? { template: request.template } : {}),
    ...(request.plugins ? { enable: request.plugins } : {}),
  };
}

type OpCtx = Parameters<OperationSpec["handler"]>[1];
type CreateDeps = {
  readonly store: WorkspaceOptions["store"];
  readonly available: WorkspaceOptions["available"];
  readonly policy?: WorkspaceOptions["policy"] | undefined;
  readonly onActiveChange?: WorkspaceOptions["onActiveChange"] | undefined;
  readonly navigationDefaults?: WorkspaceOptions["navigationDefaults"] | undefined;
};
function createWorkspace(
  request: ReturnType<typeof parseCreate>,
  { store, available, policy, onActiveChange, navigationDefaults }: CreateDeps,
  catalog: CatalogLookup,
  ctx: OpCtx,
) {
  const create = async (selection: { enable?: readonly string[] }) => {
    ctx.signal.throwIfAborted();
    const navigation = navigationDefaults?.(request.template);
    const record = await store.createAsync(
      {
        ...request,
        plugins: selection.enable ?? [],
        ...(navigation ? { navigation } : {}),
      },
      ctx.signal,
    );
    await onActiveChange?.(record);
    return { outcome: "committed" as const, value: record };
  };
  if (!request.template && !request.plugins?.length) return create({});
  return readCatalog(catalog, ctx.signal, (snapshot) =>
    create(resolveComposition({ catalog: snapshot, available, policy }, { plugins: [] }, createSelection(request))),
  );
}
function createOp(options: WorkspaceOptions, catalog: CatalogLookup): OperationSpec {
  const { store, available, policy, onActiveChange, navigationDefaults } = options;
  return {
    name: workspaceCreateOperation.name,
    description: "Create a workspace, remember it on disk, and open it",
    locales: { en: { title: "Create workspace" }, ru: { title: "Создание пространства" } },
    permission: "workspace.write",
    scope: "app",
    mode: "write",
    inputSchema: createSchema,
    validate: (input) => {
      parseCreate(input);
      return true;
    },
    inputDescription:
      "Object with name and optional id, template, contentLanguage, translationLanguages, timeZone, plugins",
    inputExample: {
      name: "My Space",
      template: "tracker",
      contentLanguage: "en",
      translationLanguages: ["ru"],
      timeZone: "Europe/Moscow",
    },
    handler: (input, ctx) =>
      createWorkspace(
        parseCreate(input),
        { store, available, policy, onActiveChange, navigationDefaults },
        catalog,
        ctx,
      ),
  };
}

function openOp({ store, onActiveChange }: WorkspaceOptions, catalog: CatalogLookup): OperationSpec {
  return {
    name: workspaceOpenOperation.name,
    description: "Open an existing workspace and remember it as last opened",
    locales: { en: { title: "Open workspace" }, ru: { title: "Открытие пространства" } },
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
        const record = await store.openAsync(parseOpen(input).workspaceId, ctx.signal);
        await onActiveChange?.(record);
        return { outcome: "committed" as const, value: record };
      }),
  };
}

function updatePluginsOp(
  { store, available, policy, onActiveChange }: WorkspaceOptions,
  catalog: CatalogLookup,
): OperationSpec {
  return {
    name: "workspace.update-plugins",
    description: "Enable or disable plugins and template in the current workspace",
    locales: { en: { title: "Update workspace plugins" }, ru: { title: "Обновление плагинов пространства" } },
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
        const record = await store.updatePluginsAsync(
          ctx.workspaceId,
          (current) =>
            resolveComposition(
              { catalog: snapshot, available, policy },
              {
                ...current,
                plugins: selectedPlugins(current, () => snapshot.templates.filter((item) => item.builtin)),
              },
              parseUpdatePlugins(input),
            ),
          ctx.signal,
        );
        await onActiveChange?.(record);
        return { outcome: "committed" as const, value: record };
      }),
  };
}

function updateSettingsOp({ store, onActiveChange }: WorkspaceOptions): OperationSpec {
  return {
    name: workspaceUpdateSettingsOperation.name,
    description:
      "Update the source language, translation languages, time zone, and reference ID prefixes for the current workspace",
    locales: { en: { title: "Update workspace settings" }, ru: { title: "Обновление настроек пространства" } },
    permission: "workspace.write",
    scope: "workspace",
    mode: "write",
    inputSchema: updateSettingsSchema,
    validate: (input) => {
      parseUpdateSettings(input);
      return true;
    },
    inputDescription:
      "Object with contentLanguage (BCP 47 tag), translationLanguages (BCP 47 tag list), timeZone (IANA time zone), and/or idPrefixes (entity type to uppercase prefix)",
    inputExample: {
      contentLanguage: "en",
      translationLanguages: ["ru"],
      timeZone: "Europe/Moscow",
      idPrefixes: { requirement: "NEED", adr: "DEC" },
    },
    async handler(input, ctx) {
      ctx.signal.throwIfAborted();
      const record = await store.updateSettingsAsync(ctx.workspaceId, parseUpdateSettings(input), ctx.signal);
      await onActiveChange?.(record);
      return { outcome: "committed" as const, value: record };
    },
  };
}

function renameOp({ store, onActiveChange }: WorkspaceOptions): OperationSpec {
  return {
    name: workspaceRenameOperation.name,
    description: "Rename an existing workspace",
    locales: { en: { title: "Rename workspace" }, ru: { title: "Переименование пространства" } },
    permission: "workspace.write",
    scope: "app",
    mode: "write",
    inputSchema: renameSchema,
    validate: (input) => {
      parseRename(input);
      return true;
    },
    inputDescription: "Object with workspaceId and name",
    inputExample: { workspaceId: "my-space", name: "Renamed Space" },
    async handler(input, ctx) {
      ctx.signal.throwIfAborted();
      const { workspaceId, name } = parseRename(input);
      const record = await store.renameAsync(workspaceId, name, ctx.signal);
      if (ctx.workspaceId === workspaceId) await onActiveChange?.(record);
      return { outcome: "committed" as const, value: record };
    },
  };
}

async function applyPostDelete(
  options: Pick<WorkspaceOptions, "onActiveChange" | "onActiveClear">,
  next: WorkspaceRecord | null,
): Promise<void> {
  if (next) await options.onActiveChange?.(next);
  else await options.onActiveClear?.();
}

function deleteOp(options: WorkspaceOptions): OperationSpec {
  const { store, onDelete } = options;
  return {
    name: workspaceDeleteOperation.name,
    description: "Delete a workspace and clean up all of its data",
    locales: { en: { title: "Delete workspace" }, ru: { title: "Удаление пространства" } },
    permission: "workspace.write",
    scope: "app",
    mode: "write",
    inputSchema: deleteSchema,
    validate: (input) => {
      parseDelete(input);
      return true;
    },
    inputDescription: "Object with workspaceId",
    inputExample: { workspaceId: "my-space" },
    async handler(input, ctx) {
      ctx.signal.throwIfAborted();
      const { workspaceId } = parseDelete(input);
      if (!store.get(workspaceId)) throw new Error("Workspace not found");
      await onDelete?.(workspaceId, ctx.signal);
      ctx.signal.throwIfAborted();
      const removed = await store.removeAsync(workspaceId, ctx.signal);
      const wasActive = ctx.workspaceId === workspaceId || removed.previousLastId === workspaceId;
      if (wasActive) await applyPostDelete(options, removed.next);
      return {
        outcome: "committed" as const,
        value: {
          deletedWorkspaceId: workspaceId,
          activeWorkspaceId: removed.next?.id ?? null,
          workspaces: removed.workspaces,
        },
      };
    },
  };
}

export const writeOps = (options: WorkspaceOptions, catalog: CatalogLookup): readonly OperationSpec[] => [
  createOp(options, catalog),
  openOp(options, catalog),
  renameOp(options),
  deleteOp(options),
  updatePluginsOp(options, catalog),
  updateSettingsOp(options),
  navigationOps(options).write,
];
