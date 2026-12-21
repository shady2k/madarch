import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";

const CHROME_CANDIDATES = ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"];

function findInPlaywrightCache(root: string): string | undefined {
  if (!fs.existsSync(root)) return undefined;
  for (const name of fs.readdirSync(root).sort().reverse()) {
    if (!name.startsWith("chromium")) continue;
    const hit = [
      path.join(root, name, "chrome-linux64", "chrome"),
      path.join(root, name, "chrome-linux", "chrome"),
      path.join(root, name, "chrome-headless-shell-linux64", "chrome-headless-shell"),
    ].find((p) => fs.existsSync(p));
    if (hit) return hit;
  }
  return undefined;
}

function findChromium(): string {
  if (process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH)) return process.env.CHROME_PATH;
  const sysHit = CHROME_CANDIDATES.find((p) => fs.existsSync(p));
  if (sysHit) return sysHit;
  const cacheDirs = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    process.env.HOME ? path.join(process.env.HOME, ".cache", "ms-playwright") : undefined,
    "/home/debian.guest/.cache/ms-playwright",
    "/root/.cache/ms-playwright",
  ].filter((d): d is string => Boolean(d));
  for (const dir of cacheDirs) {
    const hit = findInPlaywrightCache(dir);
    if (hit) return hit;
  }
  throw new Error("Chromium binary not found for browser regression tests");
}

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => {
        resolve(port);
      });
    });
  });
}

async function waitForHealth(url: string, deadline: number): Promise<void> {
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/health`);
      if (res.ok && ((await res.json()) as { ready?: boolean }).ready) return;
    } catch {
      // Server still starting.
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for web server at ${url}`);
}

function stopProcess(proc: ChildProcess, onExit?: () => void): Promise<void> {
  proc.kill("SIGTERM");
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      onExit?.();
      resolve();
    };
    proc.once("exit", finish);
    setTimeout(finish, 2000);
  });
}

interface MemoryWebServer {
  readonly url: string;
  invoke(operation: string, input: Record<string, unknown>): Promise<Record<string, unknown>>;
  stop(): Promise<void>;
}

export async function startMemoryWebServer(): Promise<MemoryWebServer> {
  const port = await getFreePort();
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-ui-browser-"));
  const url = `http://127.0.0.1:${String(port)}`;
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    MADARCH_GRAPH: "memory",
    MADARCH_WEB_HOST: "127.0.0.1",
    MADARCH_WEB_PORT: String(port),
    MADARCH_NO_OPEN: "1",
    MADARCH_HOME: homeDir,
  };
  delete env.MADARCH_PG_URL;
  delete env.MADARCH_HOST_ACCESS;
  const proc = spawn(process.execPath, ["apps/madarch/src/main.ts", "serve", "--no-open"], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  await waitForHealth(url, Date.now() + 25_000);
  return {
    url,
    async invoke(operation, input) {
      const res = await fetch(`${url}/api/operations/invoke?name=${encodeURIComponent(operation)}`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-madarch-request": "invoke" },
        body: JSON.stringify(input),
      });
      if (!res.ok) throw new Error(`invoke ${operation} failed: ${String(res.status)}`);
      const body = (await res.json()) as { value?: Record<string, unknown> };
      return body.value ?? {};
    },
    stop: () =>
      stopProcess(proc, () => {
        fs.rmSync(homeDir, { recursive: true, force: true });
      }),
  };
}

export interface CdpPage {
  setViewport(width: number, height: number): Promise<void>;
  navigate(url: string): Promise<void>;
  evalJs<T>(expression: string): Promise<T>;
  waitFor(predicateJs: string, timeoutMs?: number): Promise<void>;
  clickPoint(x: number, y: number): Promise<void>;
  close(): Promise<void>;
}

type RpcFn = (method: string, params?: Record<string, unknown>, sessionId?: string) => Promise<unknown>;

function createPipeRpc(writer: NodeJS.WritableStream, reader: NodeJS.ReadableStream): RpcFn {
  let nextId = 1;
  let buf = "";
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  const dispatch = (raw: string) => {
    if (!raw) return;
    const msg = JSON.parse(raw) as { id?: number; result?: unknown; error?: { message?: string } };
    const slot = msg.id === undefined ? undefined : pending.get(msg.id);
    if (!slot) return;
    pending.delete(msg.id as number);
    if (msg.error) slot.reject(new Error(msg.error.message ?? "CDP error"));
    else slot.resolve(msg.result);
  };
  reader.on("data", (chunk: Buffer) => {
    buf += chunk.toString("utf8");
    const parts = buf.split("\0");
    buf = parts.pop() ?? "";
    for (const part of parts) dispatch(part);
  });
  return (method, params = {}, sessionId) => {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      writer.write(`${JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })}\0`);
    });
  };
}

function buildCdpPage(
  send: (m: string, p?: Record<string, unknown>) => Promise<unknown>,
  close: () => Promise<void>,
): CdpPage {
  const evalJs = async <T>(expression: string): Promise<T> => {
    const res = (await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })) as {
      result?: { value?: T };
      exceptionDetails?: { text?: string };
    };
    if (res.exceptionDetails) throw new Error(res.exceptionDetails.text ?? "Runtime.evaluate failed");
    return res.result?.value as T;
  };
  return {
    setViewport: async (width, height) => {
      await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 700 });
    },
    navigate: async (url) => {
      await send("Page.navigate", { url });
    },
    evalJs,
    waitFor: async (predicateJs, timeoutMs = 10_000) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (await evalJs<boolean>(`Boolean(${predicateJs})`)) return;
        await new Promise((r) => setTimeout(r, 80));
      }
      throw new Error(`waitFor timed out: ${predicateJs}`);
    },
    clickPoint: async (x, y) => {
      await send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
      await send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
    },
    close,
  };
}

export async function launchCdpPage(): Promise<CdpPage> {
  const proc = spawn(
    findChromium(),
    [
      "--headless=new",
      "--remote-debugging-pipe",
      "--no-sandbox",
      "--disable-gpu",
      "--disable-dev-shm-usage",
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"] },
  );
  const rpc = createPipeRpc(proc.stdio[3] as NodeJS.WritableStream, proc.stdio[4] as NodeJS.ReadableStream);
  const { targetId } = (await rpc("Target.createTarget", { url: "about:blank" })) as { targetId: string };
  const { sessionId } = (await rpc("Target.attachToTarget", { targetId, flatten: true })) as { sessionId: string };
  const send = (method: string, params: Record<string, unknown> = {}) => rpc(method, params, sessionId);
  await send("Page.enable");
  await send("Runtime.enable");
  return buildCdpPage(send, () => stopProcess(proc));
}

void test("createPipeRpc frames null-delimited CDP messages without a browser binary", async () => {
  const [writer, reader] = [new PassThrough(), new PassThrough()];
  const rpc = createPipeRpc(writer, reader);
  const req = rpc("Runtime.evaluate", { expression: "1+1" }, "s1");
  const sent = JSON.parse(String(writer.read()).replace(/\0$/, "")) as { id: number; sessionId?: string };
  assert.equal(sent.sessionId, "s1");
  reader.write(`${JSON.stringify({ id: sent.id, result: { ok: true } })}\0`);
  assert.deepEqual(await req, { ok: true });
});
