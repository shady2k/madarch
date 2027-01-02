import {
  connectionsConnectOperation,
  connectionsListOperation,
  connectionsRemoveOperation,
  connectionsTypesOperation,
} from "@madarch/contract-fill";
import {
  PublicOperationError,
  type OperationContext,
  type OperationProvider,
  type OperationSchema,
  type OperationSpec,
} from "@madarch/contract-operations";
import { connectSchema, disconnectSchema, emptySchema, foldersSchema } from "./fill.operation-schemas.ts";
import type { SourceConnection, SourceConnector, SourceSelection } from "@madarch/contract-source";

export interface SourceFolderEntry {
  readonly name: string;
  readonly path: string;
  readonly git?: boolean;
}

export interface SourceFolderListing {
  readonly path: string | null;
  readonly parent: string | null;
  readonly roots: readonly string[];
  readonly items: readonly SourceFolderEntry[];
}

export interface ConnectionOptions {
  readonly cachePath: (workspace: string, source: string) => string;
  readonly store: {
    list(workspace: string): readonly unknown[];
    update(workspace: string, change: (items: readonly unknown[]) => readonly unknown[]): void | Promise<void>;
  };
  readonly enabled: (workspace: string, type: string) => boolean;
  readonly folders?: (path: string | undefined, signal: AbortSignal) => Promise<SourceFolderListing>;
}

function list(options: ConnectionOptions, workspace: string): readonly SourceConnection[] {
  // The workspace store is server-owned and only this module writes this collection.
  return options.store.list(workspace) as readonly SourceConnection[];
}
const publicItem = ({ id, type, inspection }: SourceConnection, connectors: ReadonlyMap<string, SourceConnector>) => ({
  id,
  connectorId: type,
  supportsRevision: connectors.get(type)?.supportsRevision === true,
  displayName: inspection.title,
  repositoryName: inspection.repositoryName ?? inspection.title,
  ...(inspection.branch === undefined ? {} : { branch: inspection.branch }),
  ...(inspection.commit === undefined ? {} : { commit: inspection.commit }),
  ...(inspection.url === undefined ? {} : { remoteAddress: inspection.url }),
  ...(inspection.alternatives === undefined ? {} : { alternatives: inspection.alternatives }),
});
const publicItems = (options: ConnectionOptions, connectors: ReadonlyMap<string, SourceConnector>, workspace: string) =>
  list(options, workspace).map((source) => publicItem(source, connectors));
function op(
  name: string,
  en: string,
  ru: string,
  inputSchema: OperationSchema,
  mode: "read" | "write",
  handler: OperationSpec["handler"],
): OperationSpec {
  return {
    name,
    description: en,
    locales: { en: { title: en }, ru: { title: ru } },
    inputSchema,
    mode,
    permission: `workspace.${mode}`,
    handler,
  };
}
function direct(ctx: OperationContext) {
  ctx.signal.throwIfAborted();
  if (ctx.runPrincipal) throw new PublicOperationError("access_denied");
}

export function createConnections(options: ConnectionOptions, connectors: ReadonlyMap<string, SourceConnector>) {
  const available = (workspace: string, type: string) => {
    const connector = options.enabled(workspace, type) && connectors.get(type);
    if (!connector) throw new PublicOperationError("access_denied");
    return connector;
  };
  function find(workspace: string, id: string) {
    const item = list(options, workspace).find((source) => source.id === id);
    if (!item) throw new Error("Connect and select a source first");
    return item;
  }
  async function remove(workspace: string, id: string) {
    const source = find(workspace, id);
    const connector = connectors.get(source.type);
    if (!connector) throw new Error("Source type unavailable");
    await connector.remove(options.cachePath(workspace, id));
    await options.store.update(workspace, (items) => items.filter((item) => (item as SourceConnection).id !== id));
  }
  return {
    provider: providerFor(options, connectors, connectWith(options, connectors, available), remove, available),
    async snapshot(workspace: string, id: string, selection: SourceSelection, signal: AbortSignal) {
      const source = find(workspace, id);
      const connector = available(workspace, source.type);
      const revision = selection.revision ?? source.branch;
      const resolved = revision === undefined ? selection : { ...selection, revision };
      const result = await connector.snapshotAt(source.location, options.cachePath(workspace, id), resolved, signal);
      signal.throwIfAborted();
      find(workspace, id);
      available(workspace, source.type);
      return result;
    },
  };
}

type ConnectInput = { type: string; location: string; name?: string; branch?: string };
type ConnectReceipt = { outcome: "committed"; value: ReturnType<typeof publicItem> };
type Connect = (workspace: string, input: ConnectInput, signal: AbortSignal) => Promise<ConnectReceipt>;
function connectionOptions(input: ConnectInput) {
  return { name: input.name?.trim() || undefined, branch: input.branch?.trim() || undefined };
}
function checkRedirect(branch: string | undefined) {
  if (branch) throw new PublicOperationError("validation");
}
function sourceRecord(
  id: string,
  type: string,
  location: string,
  inspection: SourceConnection["inspection"],
  name: string | undefined,
  branch: string | undefined,
): SourceConnection {
  return {
    id,
    type,
    location,
    inspection: name ? { ...inspection, repositoryName: inspection.title, title: name } : inspection,
    ...(branch ? { branch } : {}),
  };
}
function connectWith(
  options: ConnectionOptions,
  connectors: ReadonlyMap<string, SourceConnector>,
  available: (workspace: string, type: string) => SourceConnector,
): Connect {
  async function connect(workspace: string, input: ConnectInput, signal: AbortSignal): Promise<ConnectReceipt> {
    const id = crypto.randomUUID();
    const cache = options.cachePath(workspace, id);
    const location = input.location.trim();
    if (!location) throw new PublicOperationError("validation");
    const { name, branch } = connectionOptions(input);
    let type = input.type;
    let connector = available(workspace, type);
    try {
      let inspection = await connector.inspect(location, cache, signal, branch);
      if (inspection.redirectType) {
        checkRedirect(branch);
        type = inspection.redirectType;
        connector = available(workspace, type);
        inspection = await connector.inspect(location, cache, signal, branch);
      }
      signal.throwIfAborted();
      available(workspace, type);
      const source = sourceRecord(id, type, location, inspection, name, branch);
      await options.store.update(workspace, (items) => [...items, source]);
      return { outcome: "committed", value: publicItem(source, connectors) };
    } catch (error) {
      await connector.remove(cache).catch(() => undefined);
      signal.throwIfAborted();
      throw error;
    }
  }
  return connect;
}
function previewOperation(available: (workspace: string, type: string) => SourceConnector) {
  return op(
    "connections.preview",
    "Check local repository",
    "Проверить локальный репозиторий",
    connectSchema,
    "read",
    async (input, ctx) => {
      direct(ctx);
      const { type, location } = input as ConnectInput;
      const connector = available(ctx.workspaceId, type);
      if (!connector.previewLocal) throw new PublicOperationError("validation");
      const info = await connector.previewLocal(location, ctx.signal);
      return { branch: info.branch, commit: info.commit };
    },
  );
}
function providerFor(
  options: ConnectionOptions,
  connectors: ReadonlyMap<string, SourceConnector>,
  connect: Connect,
  remove: (workspace: string, id: string) => Promise<void>,
  available: (workspace: string, type: string) => SourceConnector,
): OperationProvider {
  return {
    owner: "connections",
    prefix: "connections",
    operations: [
      listOperation(options, connectors),
      typesOperation(options, connectors),
      connectOperation(connect),
      removeOperation(remove),
      previewOperation(available),
      foldersOperation(options),
    ],
  };
}
function typesOperation(options: ConnectionOptions, connectors: ReadonlyMap<string, SourceConnector>): OperationSpec {
  return op(
    connectionsTypesOperation.name,
    "List source types",
    "Список типов источников",
    emptySchema,
    "read",
    (_input, ctx) =>
      Promise.resolve({
        items: [...connectors]
          .filter(([id]) => options.enabled(ctx.workspaceId, id))
          .map(([id, { type, supportsRemote }]) => ({
            id,
            displayNames: type.title,
            locationLabels: type.field,
            supportsRemote: supportsRemote === true,
          })),
      }),
  );
}
function connectOperation(connect: Connect): OperationSpec {
  return op(
    connectionsConnectOperation.name,
    "Connect source",
    "Подключить источник",
    connectSchema,
    "write",
    (input, ctx) => {
      direct(ctx);
      return connect(ctx.workspaceId, input as ConnectInput, ctx.signal);
    },
  );
}
function removeOperation(remove: (workspace: string, id: string) => Promise<void>) {
  return op(
    connectionsRemoveOperation.name,
    "Disconnect source",
    "Отключить источник",
    disconnectSchema,
    "write",
    removeHandler(remove),
  );
}

function listOperation(options: ConnectionOptions, connectors: ReadonlyMap<string, SourceConnector>): OperationSpec {
  return op(
    connectionsListOperation.name,
    "List connected sources",
    "Список подключённых источников",
    emptySchema,
    "read",
    (_input, ctx) => Promise.resolve({ items: publicItems(options, connectors, ctx.workspaceId) }),
  );
}

function foldersOperation(options: ConnectionOptions): OperationSpec {
  return op(
    "connections.folders",
    "List allowed source folders",
    "Список разрешённых папок источников",
    foldersSchema,
    "read",
    (input, ctx) => {
      direct(ctx);
      if (!options.folders) throw new PublicOperationError("access_denied");
      return options.folders((input as { path?: string }).path, ctx.signal);
    },
  );
}

function removeHandler(remove: (workspace: string, id: string) => Promise<void>): OperationSpec["handler"] {
  return async (input, ctx) => {
    direct(ctx);
    const { id } = input as { id: string };
    await remove(ctx.workspaceId, id);
    return { outcome: "committed" };
  };
}
