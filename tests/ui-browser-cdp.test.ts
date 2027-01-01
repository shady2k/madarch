import { z } from "zod";
import { graphRow, graphValue, type GraphRow, type GraphValue } from "../packages/contracts/graph/src/index.ts";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
const CHROME_CANDIDATES = ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"];
const CHROME_PATHS = [
  ["chrome-linux64", "chrome"],
  ["chrome-linux", "chrome"],
  ["chrome-headless-shell-linux64", "chrome-headless-shell"],
] as const;

function findInPlaywrightCache(root: string): string | undefined {
  if (!fs.existsSync(root)) return undefined;
  for (const name of fs.readdirSync(root).sort().reverse()) {
    if (!name.startsWith("chromium")) continue;
    const hit = CHROME_PATHS.map((parts) => path.join(root, name, ...parts)).find((p) => fs.existsSync(p));
    if (hit) return hit;
  }
  return undefined;
}

export function findChromium(): string {
  if (process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH)) return process.env.CHROME_PATH;
  const sysHit = CHROME_CANDIDATES.find((p) => fs.existsSync(p));
  if (sysHit) return sysHit;
  const homeCache = process.env.HOME ? path.join(process.env.HOME, ".cache", "ms-playwright") : undefined;
  const cacheDirs = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    homeCache,
    "/home/debian.guest/.cache/ms-playwright",
    "/root/.cache/ms-playwright",
  ].filter((d): d is string => Boolean(d));
  for (const dir of cacheDirs) {
    const hit = findInPlaywrightCache(dir);
    if (hit) return hit;
  }
  throw new Error("Chromium binary not found");
}

const getFreePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const srv = net.createServer().on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      srv.close(() => {
        resolve(typeof addr === "object" && addr ? addr.port : 0);
      });
    });
  });

async function waitForHealth(url: string, deadline: number): Promise<void> {
  while (Date.now() < deadline) {
    const res = await fetch(`${url}/health`).catch(() => undefined);
    if (res?.ok && ((await res.json()) as { ready?: boolean }).ready) return;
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
  invoke(operation: string, input: GraphRow): Promise<GraphRow>;
  stop(): Promise<void>;
}

export function startMemoryWebServer(extraEnv?: Readonly<Record<string, string>>): Promise<MemoryWebServer> {
  return startBrowserServer(undefined, extraEnv);
}

function serverEnv(
  port: number,
  homeDir: string,
  pgUrl: string | undefined,
  extraEnv: Readonly<Record<string, string>> | undefined,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    MADARCH_GRAPH: "memory",
    MADARCH_WEB_HOST: "127.0.0.1",
    MADARCH_WEB_PORT: String(port),
    MADARCH_NO_OPEN: "1",
    MADARCH_HOME: homeDir,
    ...extraEnv,
  };
  if (pgUrl) {
    env.MADARCH_PG_URL = pgUrl;
    delete env.MADARCH_GRAPH;
  } else delete env.MADARCH_PG_URL;
  delete env.MADARCH_HOST_ACCESS;
  return env;
}

function ownerSession(url: string): () => Promise<string> {
  let session: string | undefined;
  return async () => {
    if (session !== undefined) return session;
    const login = await fetch(`${url}/api/auth/local`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: url },
      body: "{}",
    });
    const cookie = login.headers.get("set-cookie")?.split(";")[0];
    if (login.status !== 204 || !cookie) throw new Error(`owner login failed: ${String(login.status)}`);
    session = cookie;
    return session;
  };
}
export async function startBrowserServer(
  pgUrl?: string,
  extraEnv?: Readonly<Record<string, string>>,
  executable?: string,
): Promise<MemoryWebServer> {
  const port = await getFreePort();
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-ui-browser-"));
  const url = `http://127.0.0.1:${String(port)}`;
  const args = executable ? ["serve", "--no-open"] : ["apps/madarch/src/main.ts", "serve", "--no-open"];
  const proc = spawn(executable ?? process.execPath, args, {
    env: serverEnv(port, homeDir, pgUrl, extraEnv),
    stdio: ["ignore", "pipe", "pipe"],
  });
  proc.stdout.resume();
  proc.stderr.resume();
  await waitForHealth(url, Date.now() + 25_000);
  const cookie = ownerSession(url);
  return {
    url,
    async invoke(operation, input) {
      const res = await fetch(`${url}/api/operations/invoke?name=${encodeURIComponent(operation)}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: url,
          cookie: await cookie(),
          "x-madarch-request": "invoke",
        },
        body: JSON.stringify(input),
      });
      if (!res.ok) throw new Error(`invoke ${operation} failed: ${String(res.status)} ${await res.text()}`);
      return operationResponse.parse(await res.json()).value ?? {};
    },
    stop: () =>
      stopProcess(proc, () => {
        fs.rmSync(homeDir, { recursive: true, force: true });
      }),
  };
}

export interface CdpPage {
  screenshot(path: string): Promise<void>;
  setViewport(width: number, height: number): Promise<void>;
  navigate(url: string): Promise<void>;
  evalJs<T>(expression: string): Promise<T>;
  waitFor(predicateJs: string, timeoutMs?: number): Promise<void>;
  pressKey(key: "Enter" | " " | "Tab"): Promise<void>;
  clickPoint(x: number, y: number): Promise<void>;
  wheel(x: number, y: number, deltaX: number, deltaY: number, ctrl?: boolean): Promise<void>;
  spreadTouches(x: number, y: number): Promise<void>;
  close(): Promise<void>;
}

const operationResponse = z.object({ value: graphRow.nullish() });
const rpcMessage = z.object({
  id: z.number().optional(),
  method: z.string().optional(),
  params: graphRow.optional(),
  result: graphValue.optional(),
  error: z.object({ message: z.string().optional() }).optional(),
});
type RpcResult = GraphValue | undefined;

type CdpEventFn = (method: string, params: GraphRow) => void;
type PendingSlot = {
  resolve: (v: RpcResult) => void;
  reject: (e: Error) => void;
  timeout: ReturnType<typeof setTimeout>;
};
type RpcFn = (method: string, params?: GraphRow, sessionId?: string) => Promise<RpcResult>;

function handleRpcLine(raw: string, pending: Map<number, PendingSlot>, onEvent?: CdpEventFn): void {
  const msg = rpcMessage.parse(JSON.parse(raw));
  if (msg.id === undefined) {
    if (msg.method) onEvent?.(msg.method, msg.params ?? {});
    return;
  }
  const slot = pending.get(msg.id);
  if (!slot) return;
  pending.delete(msg.id);
  clearTimeout(slot.timeout);
  if (msg.error) slot.reject(new Error(msg.error.message ?? "CDP error"));
  else slot.resolve(msg.result);
}

function createPipeRpc(writer: NodeJS.WritableStream, reader: NodeJS.ReadableStream, onEvent?: CdpEventFn): RpcFn {
  let nextId = 1;
  let buf = "";
  const pending = new Map<number, PendingSlot>();
  reader.on("data", (chunk: Buffer) => {
    const parts = (buf + chunk.toString("utf8")).split("\0");
    buf = parts.pop() ?? "";
    for (const raw of parts) if (raw) handleRpcLine(raw, pending, onEvent);
  });
  return (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      const timeout = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Chromium did not answer ${method} within 5 seconds`));
      }, 5000);
      pending.set(id, { resolve, reject, timeout });
      writer.write(`${JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })}\0`);
    });
}

function cdpWaitFor(evalJs: CdpPage["evalJs"]): CdpPage["waitFor"] {
  return async (predicateJs, timeoutMs = 10_000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await evalJs<boolean>(`Boolean(${predicateJs})`)) return;
      await new Promise((r) => setTimeout(r, 80));
    }
    throw new Error(`waitFor timed out: ${predicateJs}`);
  };
}

async function spreadTouches(
  send: (method: string, params?: GraphRow) => Promise<RpcResult>,
  x: number,
  y: number,
): Promise<void> {
  const points = (radius: number) => [
    { id: 0, x: x - radius, y },
    { id: 1, x: x + radius, y },
  ];
  await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 2 });
  try {
    await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: points(30) });
    await send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: points(65) });
    await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  } finally {
    await send("Emulation.setTouchEmulationEnabled", { enabled: false });
  }
}

const evaluationResult = z.object({
  result: z.object({ value: graphValue.optional() }).optional(),
  exceptionDetails: z.object({ text: z.string().optional() }).optional(),
});

function buildCdpPage(send: (m: string, p?: GraphRow) => Promise<RpcResult>, close: () => Promise<void>): CdpPage {
  const evalJs = async <T>(expression: string): Promise<T> => {
    const res = evaluationResult.parse(
      await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }),
    );
    if (res.exceptionDetails) throw new Error(res.exceptionDetails.text ?? "Runtime.evaluate failed");
    return res.result?.value as T;
  };
  return {
    setViewport: async (w, h) => {
      await send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: w < 700 });
    },
    navigate: async (url) => {
      await send("Page.navigate", { url });
    },
    async screenshot(path) {
      const { data } = z.object({ data: z.string() }).parse(await send("Page.captureScreenshot", { format: "png" }));
      fs.writeFileSync(path, Buffer.from(data, "base64"));
    },
    evalJs,
    waitFor: cdpWaitFor(evalJs),
    clickPoint: async (x, y) => {
      await send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
      await send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
    },
    wheel: async (x, y, deltaX, deltaY, ctrl = false) => {
      await send("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX, deltaY, modifiers: ctrl ? 2 : 0 });
    },
    spreadTouches: (x, y) => spreadTouches(send, x, y),
    pressKey: async (key) => {
      const extra = key === "Tab" ? { code: "Tab", windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 } : {};
      for (const type of ["keyDown", "keyUp"]) await send("Input.dispatchKeyEvent", { type, key, ...extra });
    },
    close,
  };
}

export async function launchCdpPage(onEvent?: CdpEventFn): Promise<CdpPage> {
  const flags = [
    "--headless=new",
    "--remote-debugging-pipe",
    "--no-sandbox",
    "--disable-gpu",
    "--disable-dev-shm-usage",
    "about:blank",
  ];
  const proc = spawn(findChromium(), flags, { stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"] });
  proc.stderr?.resume();
  const rpc = createPipeRpc(proc.stdio[3] as NodeJS.WritableStream, proc.stdio[4] as NodeJS.ReadableStream, onEvent);
  const { targetId } = z
    .object({ targetId: z.string() })
    .parse(await rpc("Target.createTarget", { url: "about:blank" }));
  const { sessionId } = z
    .object({ sessionId: z.string() })
    .parse(await rpc("Target.attachToTarget", { targetId, flatten: true }));
  const send = (method: string, params: GraphRow = {}) => rpc(method, params, sessionId);
  await Promise.all([
    send("Page.enable"),
    send("Runtime.enable"),
    ...(onEvent ? [send("Log.enable"), send("Network.enable")] : []),
  ]);
  return buildCdpPage(send, () => stopProcess(proc));
}
void test("createPipeRpc frames null-delimited CDP messages without a browser binary", async () => {
  const [writer, reader] = [new PassThrough(), new PassThrough()];
  const rpc = createPipeRpc(writer, reader);
  const req = rpc("Runtime.evaluate", { expression: "1+1" }, "s1");
  const sent = z
    .object({ id: z.number(), sessionId: z.string().optional() })
    .parse(JSON.parse(String(writer.read()).replace(/\0$/, "")));
  assert.equal(sent.sessionId, "s1");
  reader.write(`${JSON.stringify({ id: sent.id, result: { ok: true } })}\0`);
  assert.deepEqual(await req, { ok: true });
});
