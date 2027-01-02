import { network } from "@madarch/contract-network";
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { marketplaceCatalog } from "@madarch/contract-marketplace";
import { marketplaceFiles } from "@madarch/contract-marketplace-files";
import { workspaceState } from "@madarch/contract-workspace-state";
import { createMarketplace, marketplaceOperations } from "@madarch/plugin-marketplace";
import { createMarketplaceStorage } from "@madarch/plugin-marketplace-storage";
import { createNetwork } from "@madarch/plugin-network";
import { createWorkspace, workspaceOperations } from "@madarch/plugin-workspace";
import { presetViews } from "./entities.ts";
import { migrateWorkspace } from "./workspace-migration.ts";
import {
  createPostgresWorkspaceStorage,
  createWorkspaceStorage,
  type PostgresWorkspaceStorageOptions,
} from "@madarch/plugin-workspace-storage";
import { storageGrant } from "@madarch/plugin-postgres";
import type { Host } from "./host.ts";
import { cachedEnabledPlugins } from "./plugin-enabled-cache.ts";

type BuiltinCatalog = NonNullable<Parameters<typeof createMarketplace>[0]["builtin"]>;

interface ServeOptions {
  readonly open: boolean;
  readonly help: boolean;
  readonly invalid: boolean;
}

export function isServeInvocation(args: readonly string[]): boolean {
  if (args.length === 0) return true;
  if (args[0] === "serve") return true;
  return args.every((arg) => arg === "--no-open");
}

export function parseServeArgs(args: readonly string[]): ServeOptions {
  const rest = args[0] === "serve" ? args.slice(1) : args;
  let open = process.env.MADARCH_NO_OPEN !== "1";
  let help = false;
  for (const arg of rest) {
    if (arg === "--no-open") open = false;
    else if (arg === "--help" || arg === "-h") help = true;
    else return { open: false, help: false, invalid: true };
  }
  return { open, help, invalid: false };
}

export function resolveServerUrl(env: NodeJS.ProcessEnv): string {
  const origin = env.MADARCH_WEB_ORIGIN?.trim();
  if (origin) return origin;
  const host = env.MADARCH_WEB_HOST?.trim() || "127.0.0.1";
  const port = env.MADARCH_WEB_PORT?.trim() || "7823";
  return `http://${host}:${port}`;
}

function browserCmd(url: string): readonly [string, readonly string[]] {
  if (process.platform === "darwin") return ["open", [url]];
  if (process.platform === "win32") return ["cmd", ["/c", "start", "", url]];
  return ["xdg-open", [url]];
}

export function openBrowser(url: string, env: NodeJS.ProcessEnv = process.env): boolean {
  if (process.platform === "linux" && !env.DISPLAY && !env.WAYLAND_DISPLAY) return false;
  const [cmd, args] = browserCmd(url);
  try {
    const child = spawn(cmd, [...args], { stdio: "ignore", detached: true });
    child.on("error", () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}

function resolveStateDir(env: NodeJS.ProcessEnv): string {
  const custom = env.MADARCH_HOME?.trim();
  return custom || path.join(os.homedir(), ".madarch");
}

function startGrants(postgres = false) {
  return {
    network: { read: [], provide: [network] },
    "workspace-storage": { read: postgres ? [storageGrant] : [], provide: [workspaceState] },
    "marketplace-storage": { read: [], provide: [marketplaceFiles] },
    workspace: { read: [marketplaceCatalog, workspaceState], provide: [workspaceOperations] },
    marketplace: {
      read: [network, marketplaceFiles],
      provide: [marketplaceOperations, marketplaceCatalog],
    },
  };
}

function workspaceActivation(host: Host, initializeWorkspace?: () => Promise<void>) {
  return async ({ id }: { readonly id: string }) => {
    host.setWorkspace(id);
    await initializeWorkspace?.();
    if (host.current().workspaceId === id) host.setWorkspace(id, true);
  };
}

type StartOptions = {
  builtinCatalog?: BuiltinCatalog | undefined;
  initializeWorkspace?: (() => Promise<void>) | undefined;
  validateEntitySelection?: ((ids: ReadonlySet<string>) => void) | undefined;
  onBeforeDeleteWorkspace?: PostgresWorkspaceStorageOptions["onBeforeDelete"] | undefined;
  onDeleteWorkspace?: ((workspaceId: string, signal: AbortSignal) => void | Promise<void>) | undefined;
  policy?: Parameters<typeof createWorkspace>[0]["policy"];
  postgres?: boolean | undefined;
};
const navigationDefaults = (template: string | undefined) => presetViews(template)?.navigation;

const createWorkspaceBackend = (
  postgres?: boolean,
  onBeforeDelete?: PostgresWorkspaceStorageOptions["onBeforeDelete"],
) =>
  postgres ? createPostgresWorkspaceStorage(onBeforeDelete ? { onBeforeDelete } : undefined) : createWorkspaceStorage();

function buildWorkspace(host: Host, stateDir: string, available: ReadonlySet<string>, options: StartOptions) {
  const { initializeWorkspace, onDeleteWorkspace, policy } = options;
  const activate = workspaceActivation(host, async () => {
    pluginCache.invalidate();
    await initializeWorkspace?.();
  });
  const workspace = createWorkspace({
    stateFile: path.join(stateDir, "workspaces.json"),
    migrate: migrateWorkspace,
    available,
    ...(policy ? { policy } : {}),
    onActiveChange: (record) => {
      const selected = workspace.enabledPlugins(record.id);
      if (selected) options.validateEntitySelection?.(selected);
      return activate(record);
    },
    onActiveClear: () => {
      pluginCache.invalidate();
      host.setWorkspace("");
    },
    ...(onDeleteWorkspace ? { onDelete: onDeleteWorkspace } : {}),
    navigationDefaults,
  });
  const pluginCache = cachedEnabledPlugins(workspace.enabledPlugins, (listener) => host.subscribe(listener));
  return { workspace, enabledPlugins: pluginCache.enabled };
}

export function buildStartWiring(
  host: Host,
  env: NodeJS.ProcessEnv,
  available: ReadonlySet<string>,
  options?: StartOptions,
) {
  const { builtinCatalog, initializeWorkspace, onBeforeDeleteWorkspace, onDeleteWorkspace, policy, postgres } =
    options ?? {};
  const stateDir = resolveStateDir(env);
  const [workspaceStorage, marketplaceStorage] = [
    createWorkspaceBackend(postgres, onBeforeDeleteWorkspace),
    createMarketplaceStorage(),
  ];
  const marketplace = createMarketplace({
    pluginsRoot: path.resolve(import.meta.dirname, "../../../plugins"),
    ...(builtinCatalog ? { builtin: builtinCatalog } : {}),
    sourcesFile: path.join(stateDir, "marketplace-sources.json"),
  });
  const workspaceWiring = buildWorkspace(host, stateDir, available, { initializeWorkspace, onDeleteWorkspace, policy });
  const providers = [
    { token: workspaceOperations, owner: "workspace", prefix: "workspace" },
    { token: marketplaceOperations, owner: "marketplace", prefix: "marketplace" },
  ];
  return {
    ...workspaceWiring,
    stateDir,
    plugins: [
      createNetwork(),
      workspaceStorage.plugin,
      marketplaceStorage.plugin,
      workspaceWiring.workspace.plugin,
      marketplace.plugin,
    ],
    providers,
    grants: startGrants(Boolean(postgres)),
    opReads: [workspaceOperations, marketplaceOperations],
  };
}
