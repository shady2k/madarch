import { graphRow, type GraphRow } from "../../packages/contracts/graph/src/index.ts";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { automationStore, type AutomationStore } from "../../packages/contracts/automation/src/index.ts";
import { marketplaceCatalog } from "../../packages/contracts/marketplace/src/index.ts";
import { restoreWorkspace } from "../../apps/madarch/src/graph-wiring.ts";
import { readHost } from "../../apps/madarch/src/host.ts";
import { compose, ensureWorkspaceDefaults } from "../../apps/madarch/src/main.ts";

export interface InProcessRunServer {
  readonly url: string;
  invoke(operation: string, input: GraphRow): Promise<GraphRow>;
  withStore<T>(fn: (store: AutomationStore) => Promise<T>): Promise<T>;
  stop(): Promise<void>;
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

const ENV_KEYS = [
  "MADARCH_PG_URL",
  "MADARCH_GRAPH",
  "MADARCH_WEB_HOST",
  "MADARCH_WEB_PORT",
  "MADARCH_WEB_ORIGIN",
  "MADARCH_NO_OPEN",
  "MADARCH_HOME",
  "MADARCH_HOST_ACCESS",
  "MADARCH_PAIRING_APPROVAL",
] as const;

function applyEnv(pgUrl: string, port: number, homeDir: string): () => void {
  const prev = new Map(ENV_KEYS.map((key) => [key, process.env[key]]));
  process.env.MADARCH_PG_URL = pgUrl;
  Reflect.deleteProperty(process.env, "MADARCH_GRAPH");
  process.env.MADARCH_WEB_HOST = "127.0.0.1";
  process.env.MADARCH_WEB_PORT = String(port);
  Reflect.deleteProperty(process.env, "MADARCH_WEB_ORIGIN");
  process.env.MADARCH_NO_OPEN = "1";
  process.env.MADARCH_HOME = homeDir;
  Reflect.deleteProperty(process.env, "MADARCH_HOST_ACCESS");
  Reflect.deleteProperty(process.env, "MADARCH_PAIRING_APPROVAL");
  return () => {
    for (const [key, value] of prev) {
      if (value === undefined) Reflect.deleteProperty(process.env, key);
      else process.env[key] = value;
    }
  };
}

async function createHttpInvoker(url: string): Promise<InProcessRunServer["invoke"]> {
  const login = await fetch(`${url}/api/auth/local`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: url },
    body: "{}",
  });
  const cookie = login.headers.get("set-cookie")?.split(";")[0] ?? "";
  if (login.status !== 204 || !cookie) throw new Error(`owner login failed: ${String(login.status)}`);
  return async (operation, input) => {
    const res = await fetch(`${url}/api/operations/invoke?name=${encodeURIComponent(operation)}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: url,
        cookie,
        "x-madarch-request": "invoke",
      },
      body: JSON.stringify(input),
    });
    if (!res.ok) throw new Error(`invoke ${operation} failed: ${String(res.status)}`);
    return graphRow.optional().parse(graphRow.parse(await res.json()).value) ?? {};
  };
}

const itemCount = (raw: Record<string, unknown>): number => (Array.isArray(raw.items) ? raw.items.length : 0);

export async function assertEnsureDefaultsClean(server: Pick<InProcessRunServer, "invoke">): Promise<void> {
  const rules = await server.invoke("automation.rule.list", {});
  if (!itemCount(rules)) throw new Error("Expected at least one declared automation rule after ensure-defaults");
  const before = itemCount(await server.invoke("events.list", { category: "changes", limit: 200 }));
  await server.invoke("automation.rule.ensure-defaults", {});
  const after = itemCount(await server.invoke("events.list", { category: "changes", limit: 200 }));
  if (before !== 0 || after !== 0) {
    throw new Error(
      `Expected empty changes feed after ensure-defaults, got before=${String(before)} after=${String(after)}`,
    );
  }
}

export interface StartInProcessRunServerOptions {
  readonly createInvoker?: (url: string) => Promise<InProcessRunServer["invoke"]>;
  readonly afterStart?: (kernel: ReturnType<typeof compose>["kernel"]) => Promise<void>;
}

async function bootInProcessKernel(
  pgUrl: string,
  host: ReturnType<typeof readHost>,
  onKernel: (kernel: ReturnType<typeof compose>["kernel"]) => void,
  afterStart?: (kernel: ReturnType<typeof compose>["kernel"]) => Promise<void>,
) {
  const composed = compose(host, pgUrl, true, "postgres");
  const activeKernel = composed.kernel;
  onKernel(activeKernel);
  await activeKernel.start();
  if (!activeKernel.health().ready) {
    throw new Error("In-process web host failed to start");
  }
  restoreWorkspace(host, composed.start.workspace);
  if (afterStart) await afterStart(activeKernel);
  await activeKernel.use(marketplaceCatalog, (catalog) => catalog.catalog(host.current().signal));
  await ensureWorkspaceDefaults(activeKernel);
  return activeKernel;
}

export async function startInProcessRunServer(
  pgUrl: string,
  options: StartInProcessRunServerOptions = {},
): Promise<InProcessRunServer> {
  const { createInvoker = createHttpInvoker, afterStart } = options;
  const port = await getFreePort();
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-sse-lifecycle-"));
  const restoreEnv = applyEnv(pgUrl, port, homeDir);
  const url = `http://127.0.0.1:${String(port)}`;
  let kernel: ReturnType<typeof compose>["kernel"] | undefined;
  const cleanup = async () => {
    try {
      if (kernel) await kernel.stop();
    } finally {
      restoreEnv();
      fs.rmSync(homeDir, { recursive: true, force: true });
    }
  };
  try {
    const activeKernel = await bootInProcessKernel(
      pgUrl,
      readHost(process.env, true),
      (created) => {
        kernel = created;
      },
      afterStart,
    );
    const invoke = await createInvoker(url);
    return {
      url,
      invoke,
      withStore: (fn) => activeKernel.use(automationStore, fn),
      stop: cleanup,
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
