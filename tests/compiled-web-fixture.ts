import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { waitForServerUrl } from "./cli-timeout.ts";

const makeTempDir = (prefix: string): string => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      server.close(() => {
        if (!addr || typeof addr === "string") reject(new Error("Missing port"));
        else resolve(addr.port);
      });
    });
  });

export function compileFreshBinary(dir: string): string {
  const target = path.join(dir, "madarch");
  const res = spawnSync(process.execPath, ["run", "build"], {
    encoding: "utf8",
    timeout: 120_000,
  });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  fs.copyFileSync(".tmp/madarch", target);
  fs.chmodSync(target, fs.statSync(".tmp/madarch").mode);
  return target;
}

const isolatedEnv = (dir: string, port: number, hostAccess = true): NodeJS.ProcessEnv => ({
  PATH: process.env.PATH ?? "",
  HOME: dir,
  TMPDIR: dir,
  MADARCH_HOME: dir,
  MADARCH_GRAPH: "memory",
  MADARCH_WEB_PORT: String(port),
  MADARCH_WEB_HOST: "127.0.0.1",
  MADARCH_NO_OPEN: "1",
  ...(hostAccess
    ? {
        MADARCH_HOST_ACCESS: JSON.stringify({
          principal: { id: "local" },
          revision: "1",
          permissions: ["workspace.read", "workspace.write", "marketplace.read"],
        }),
      }
    : {}),
});

function stopChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    let waitTimer: ReturnType<typeof setTimeout> | undefined;
    const finish = (): void => {
      clearTimeout(killTimer);
      clearTimeout(waitTimer);
      resolve();
    };
    const killTimer = setTimeout(() => {
      child.kill("SIGKILL");
      waitTimer = setTimeout(finish, 1_000);
    }, 2_000);
    child.once("exit", finish);
    child.once("error", finish);
    child.kill("SIGTERM");
  });
}

export interface CompiledServerOptions {
  readonly seed?: (dir: string) => void;
  readonly binary?: string;
  readonly hostAccess?: boolean;
}

export async function withCompiledServer(
  run: (url: string) => Promise<void>,
  options: CompiledServerOptions = {},
): Promise<void> {
  const dir = makeTempDir("madarch-compiled-web-");
  const binary = options.binary ?? compileFreshBinary(dir);
  options.seed?.(dir);
  const port = await freePort();
  const url = `http://127.0.0.1:${String(port)}`;
  const child = spawn(binary, ["serve", "--no-open"], {
    cwd: dir,
    env: isolatedEnv(dir, port, options.hostAccess ?? true),
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    stderr += chunk;
  });
  try {
    assert.ok((await waitForServerUrl(child, url)).includes(url), stderr);
    assert.doesNotMatch(stderr, /ENOENT|\$bunfs/);
    await run(url);
  } finally {
    await stopChild(child);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
