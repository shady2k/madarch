import type { Plugin, ServiceToken } from "@madarch/plugin-api";
import type { OperationProvider, OperationSpec } from "@madarch/contract-operations";
import type { WorkspaceRecord, WorkspaceStore } from "./store.ts";

export { createWorkspaceStore } from "./store.ts";

export const workspaceOperations: ServiceToken<OperationProvider> = {
  name: "operations.provider.workspace.v1",
};

interface WorkspaceOptions {
  readonly store: WorkspaceStore;
  readonly onActiveChange?: (workspace: WorkspaceRecord) => void;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const optStr = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);

function parseEmpty(input: unknown): Record<string, never> {
  if (input === undefined || (isRecord(input) && Object.keys(input).length === 0)) return {};
  throw new Error("Expected empty object");
}

function parseStringList(value: unknown, field: string): readonly string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new Error(`Invalid ${field}`);
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || !item.trim()) throw new Error(`Invalid ${field}`);
    out.push(item.trim());
  }
  return out;
}

function parseCreate(input: unknown) {
  if (!isRecord(input)) throw new Error("Invalid name");
  const name = optStr(input.name);
  if (!name) throw new Error("Invalid name");
  const id = optStr(input.id);
  const template = optStr(input.template);
  const plugins = parseStringList(input.plugins, "plugins");
  return { name, ...(id ? { id } : {}), ...(template ? { template } : {}), ...(plugins ? { plugins } : {}) };
}

function parseOpen(input: unknown): { readonly workspaceId: string } {
  const workspaceId = isRecord(input) ? optStr(input.workspaceId) : undefined;
  if (!workspaceId) throw new Error("Invalid workspaceId");
  return { workspaceId };
}

function parseUpdatePlugins(input: unknown) {
  if (!isRecord(input)) throw new Error("Expected object");
  const enable = parseStringList(input.enable, "enable");
  const disable = parseStringList(input.disable, "disable");
  const template = optStr(input.template);
  return { ...(enable ? { enable } : {}), ...(disable ? { disable } : {}), ...(template ? { template } : {}) };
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

function createOp({ store, onActiveChange }: WorkspaceOptions): OperationSpec {
  return {
    name: "workspace.create",
    description: "Create a workspace, remember it on disk, and open it",
    permission: "workspace.write",
    scope: "app",
    mode: "write",
    inputSchema: { parse: parseCreate },
    inputDescription: "Object with name and optional id, template, plugins",
    inputExample: { name: "My Space", template: "dev-workspace" },
    handler: (input) => {
      const record = store.create(input as ReturnType<typeof parseCreate>);
      onActiveChange?.(record);
      return Promise.resolve({ outcome: "committed" as const, value: record });
    },
  };
}

function openOp({ store, onActiveChange }: WorkspaceOptions): OperationSpec {
  return {
    name: "workspace.open",
    description: "Open an existing workspace and remember it as last opened",
    permission: "workspace.write",
    scope: "app",
    mode: "write",
    inputSchema: { parse: parseOpen },
    inputDescription: "Object with workspaceId",
    inputExample: { workspaceId: "my-space" },
    handler: (input) => {
      const record = store.open((input as ReturnType<typeof parseOpen>).workspaceId);
      onActiveChange?.(record);
      return Promise.resolve({ outcome: "committed" as const, value: record });
    },
  };
}

function updatePluginsOp(store: WorkspaceStore): OperationSpec {
  return {
    name: "workspace.update-plugins",
    description: "Enable or disable plugins and template in the current workspace",
    permission: "workspace.write",
    scope: "workspace",
    mode: "write",
    inputSchema: { parse: parseUpdatePlugins },
    handler: (input, ctx) => {
      const record = store.updatePlugins(ctx.workspaceId, input as ReturnType<typeof parseUpdatePlugins>);
      return Promise.resolve({ outcome: "committed" as const, value: record });
    },
  };
}

const writeOps = (options: WorkspaceOptions): readonly OperationSpec[] => [
  createOp(options),
  openOp(options),
  updatePluginsOp(options.store),
];

export function createWorkspace(options: WorkspaceOptions): Plugin {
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
