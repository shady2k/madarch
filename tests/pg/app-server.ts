import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { waitForServerUrl } from "../cli-timeout.ts";
import { PG_URL } from "./pg-helpers.ts";

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((ok) => {
    server.listen(0, "127.0.0.1", ok);
  });
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  await new Promise<void>((ok) => {
    server.close(() => {
      ok();
    });
  });
  return addr.port;
}
export const bin = [".tmp/madarch"];
export const access = (workspaceId: string, permissions: string[]) =>
  JSON.stringify({ workspaceId, principal: { id: "local" }, revision: "1", permissions });
export async function withApp<T>(
  use: (app: {
    origin: string;
    env: NodeJS.ProcessEnv;
    post: (name: string, input: object) => Promise<Response>;
  }) => Promise<T>,
  extra: NodeJS.ProcessEnv = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "madarch-pg-app-"));
  const port = extra.MADARCH_WEB_PORT ?? String(await freePort());
  const origin = `http://127.0.0.1:${port}`;
  const env = appEnv(dir, port, origin, extra);
  const child = spawn(bin[0] ?? "", ["serve", "--no-open"], { env, stdio: ["ignore", "pipe", "pipe"] });
  const exit = new Promise<number | null>((ok, fail) => {
    child.once("exit", ok);
    child.once("error", fail);
  });
  let stderr = "";
  child.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  try {
    assert.match(await waitForServerUrl(child, env.MADARCH_WEB_ORIGIN ?? origin), /madarch listening/, stderr);
    return await use({ origin, env, post: postFor(origin, env.MADARCH_PAIRING_APPROVAL) });
  } finally {
    child.kill();
    await exit;
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function withAppHome<T>(use: (home: string) => Promise<T>) {
  const home = mkdtempSync(join(tmpdir(), "madarch-pg-state-"));
  try {
    return await use(home);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

function appEnv(dir: string, port: string, origin: string, extra: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return {
    ...process.env,
    MADARCH_PG_URL: PG_URL,
    MADARCH_GRAPH: "",
    MADARCH_HOME: dir,
    XDG_CONFIG_HOME: dir,
    MADARCH_WEB_PORT: port,
    MADARCH_WEB_HOST: "127.0.0.1",
    MADARCH_WEB_ORIGIN: origin,
    MADARCH_PAIRING_APPROVAL: undefined,
    MADARCH_HOST_ACCESS: undefined,
    ...extra,
  };
}
function postFor(origin: string, approval?: string) {
  return (name: string, input: object) =>
    fetch(`${origin}/api/operations/invoke?name=${encodeURIComponent(name)}`, {
      method: "POST",
      headers: {
        origin,
        "content-type": "application/json",
        "x-madarch-request": "invoke",
        ...(approval ? { authorization: `Basic ${btoa(`operator:${approval}`)}` } : {}),
      },
      body: JSON.stringify(input),
    });
}
