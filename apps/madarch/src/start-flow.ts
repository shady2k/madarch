import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { createMarketplace, marketplaceOperations } from "@madarch/plugin-marketplace";
import { createWorkspace, createWorkspaceStore, workspaceOperations } from "@madarch/plugin-workspace";
import type { Host } from "./host.ts";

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

export function resolveStateDir(env: NodeJS.ProcessEnv): string {
  const custom = env.MADARCH_HOME?.trim();
  return custom || path.join(os.homedir(), ".madarch");
}

export function buildStartWiring(host: Host, env: NodeJS.ProcessEnv) {
  const stateDir = resolveStateDir(env);
  const store = createWorkspaceStore(path.join(stateDir, "workspaces.json"));
  const pluginsRoot = new URL("../../../plugins", import.meta.url).pathname;
  const sourcesFile = path.join(stateDir, "marketplace-sources.json");
  const plugins = [
    createWorkspace({
      store,
      onActiveChange: (workspace) => {
        host.setWorkspace(workspace.id);
      },
    }),
    createMarketplace({
      pluginsRoot,
      sourcesFile,
      onEnable: (workspaceId, item) => {
        const enable = item.kind === "template" ? [...(item.plugins ?? []), item.id] : [item.id];
        const updated = store.updatePlugins(workspaceId, {
          enable,
          ...(item.kind === "template" ? { template: item.id } : {}),
        });
        return updated.plugins;
      },
    }),
  ];
  const providers = [
    { token: workspaceOperations, owner: "workspace", prefix: "workspace" },
    { token: marketplaceOperations, owner: "marketplace", prefix: "marketplace" },
  ];
  const grants = {
    workspace: { read: [], provide: [workspaceOperations.name] },
    marketplace: { read: [], provide: [marketplaceOperations.name] },
  };
  return { store, plugins, providers, grants, opReads: [workspaceOperations.name, marketplaceOperations.name] };
}
