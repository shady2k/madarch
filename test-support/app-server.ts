import { graphRow, graphValue } from "../packages/contracts/graph/src/index.ts";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { CLI_PROCESS_TIMEOUT_MS, waitForServerUrl } from "../tests/cli-timeout.ts";
import { createWorkspaceStorage } from "../plugins/storage/workspace/src/index.ts";
import { createWorkspaceStore } from "../plugins/platform/workspace/src/store.ts";

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((ok, fail) => probe.once("error", fail).listen(0, "127.0.0.1", ok));
  const addr = probe.address();
  assert.ok(addr && typeof addr === "object");
  await new Promise<void>((ok, fail) => {
    probe.close((error) => {
      if (error) fail(error);
      else ok();
    });
  });
  return addr.port;
}

function appEnv(extra: NodeJS.ProcessEnv, home: string, origin: string, port: number): NodeJS.ProcessEnv {
  return {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("MADARCH_"))),
    ...extra,
    MADARCH_PG_URL: extra.MADARCH_PG_URL,
    MADARCH_HOME: home,
    XDG_CONFIG_HOME: home,
    MADARCH_WEB_ORIGIN: origin,
    MADARCH_WEB_HOST: "127.0.0.1",
    MADARCH_WEB_PORT: String(port),
  };
}

function seedWorkspace(home: string, workspace?: { id: string; plugins: readonly string[] }): void {
  if (!workspace) return;
  const store = createWorkspaceStore(createWorkspaceStorage().storage, resolve(home, "workspaces.json"));
  store.create({ name: workspace.id, ...workspace });
}

export async function withAppServer<T>(
  extra: NodeJS.ProcessEnv,
  use: (app: { origin: string; status: () => { live: boolean; ready: boolean } }) => Promise<T>,
  { compiled = false, workspace }: { compiled?: boolean; workspace?: { id: string; plugins: readonly string[] } } = {},
): Promise<T> {
  const port = await freePort();
  const origin = `http://127.0.0.1:${String(port)}`;
  const home = mkdtempSync(resolve(tmpdir(), "madarch-app-test-"));
  const env = appEnv(extra, home, origin, port);
  const bin = compiled ? resolve(".tmp/madarch") : process.execPath;
  const prefix = compiled ? [] : ["apps/madarch/src/main.ts"];
  try {
    seedWorkspace(home, workspace);
    const child = spawn(bin, [...prefix, "serve", "--no-open"], { env, stdio: ["ignore", "pipe", "pipe"] });
    const exited = new Promise<void>((ok) => {
      child.once("close", ok);
    });
    let stderr = "";
    child.stderr.on("data", (data: Buffer) => {
      stderr += data.toString();
    });
    try {
      assert.ok((await waitForServerUrl(child, origin)).includes(origin), stderr);
      return await use({
        origin,
        status: () => cliStatus(bin, prefix, origin, env),
      });
    } finally {
      child.kill();
      const kill = setTimeout(() => {
        child.kill("SIGKILL");
      }, 2000);
      await exited;
      clearTimeout(kill);
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

function cliStatus(bin: string, prefix: string[], origin: string, env: NodeJS.ProcessEnv) {
  const res = spawnSync(bin, [...prefix, "--api-url", origin, "status"], {
    env,
    encoding: "utf8",
    timeout: CLI_PROCESS_TIMEOUT_MS,
  });
  assert.equal(res.status, 0, res.error?.message ?? res.stdout);
  return JSON.parse(res.stdout) as { live: boolean; ready: boolean };
}

export type AppCommand = [command: "list" | "describe" | "invoke", name?: string, input?: string];
export async function callApp(origin: string, [command, name = "", input = "{}"]: AppCommand, cookie?: string) {
  const url = new URL("/api/operations", origin);
  if (command !== "list") {
    url.pathname += `/${command}`;
    url.searchParams.set("name", name);
  }
  const response = await fetch(url, {
    ...(command === "invoke" ? { method: "POST", body: input } : {}),
    headers: {
      ...(cookie ? { cookie } : {}),
      ...(command === "invoke" ? { origin, "content-type": "application/json", "x-madarch-request": "invoke" } : {}),
    },
    signal: AbortSignal.timeout(CLI_PROCESS_TIMEOUT_MS),
  });
  const body = graphValue.parse(await response.json());
  if (command === "invoke" && response.ok) return { status: 0, output: graphRow.parse(body).value };
  return { status: response.ok ? 0 : 1, output: body };
}
