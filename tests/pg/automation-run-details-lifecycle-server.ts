import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import {
  auth,
  authStore,
  pairingRequested,
  pairingResolved,
  requestRejected,
  tokenRejected,
  tokensChanged,
} from "../../packages/contracts/auth/src/index.ts";
import { automationStore, type AutomationStore } from "../../packages/contracts/automation/src/index.ts";
import { eventLog } from "../../packages/contracts/event-log/src/index.ts";
import { marketplaceCatalog } from "../../packages/contracts/marketplace/src/index.ts";
import { mcp } from "../../packages/contracts/mcp/src/index.ts";
import { operations } from "../../packages/contracts/operations/src/index.ts";
import { platformEvents } from "../../packages/contracts/queue/src/index.ts";
import { uiExtensions, type UiModule } from "../../packages/contracts/ui/src/index.ts";
import { entityExtensions } from "../../packages/entity-runtime/src/index.ts";
import { createKernel } from "../../packages/kernel/src/bootstrap.ts";
import { authOperations, createLocalAuth } from "../../plugins/auth/local/src/index.ts";
import { createPostgresAuthStorage } from "../../plugins/storage/auth/src/index.ts";
import { createMcp } from "../../plugins/interface/mcp/src/index.ts";
import { createPostgres, storageGrant } from "../../plugins/storage/postgres/src/index.ts";
import { buildRuntimeWiring, restoreWorkspace } from "../../apps/madarch/src/graph-wiring.ts";
import { readHost } from "../../apps/madarch/src/host.ts";
import { rendererGrants, rendererPlugins } from "../../apps/madarch/src/renderers.ts";
import { uiPluginIds } from "../../apps/madarch/src/web-plugins.ts";
import { webForServe } from "../../apps/madarch/src/web.ts";

type AppKernel = ReturnType<typeof createKernel>;

export interface InProcessRunServer {
  readonly url: string;
  invoke(operation: string, input: Record<string, unknown>): Promise<Record<string, unknown>>;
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

const PG_GRANTS = {
  postgres: { read: [], provide: [storageGrant, eventLog] },
  "auth-storage-postgres": {
    read: [platformEvents, storageGrant],
    provide: [
      {
        ...authStore,
        extensions: [pairingRequested, pairingResolved, tokensChanged, tokenRejected, requestRejected],
      },
    ],
  },
  "auth-local": { read: [authStore], provide: [auth, authOperations] },
};

async function ensureWorkspaceDefaults(kernel: AppKernel): Promise<void> {
  await kernel.use(operations, async (api) => {
    for (const name of ["data-query.ensure-defaults", "automation.rule.ensure-defaults"]) {
      if (api.describe(name)) await api.invoke(name, {}).catch(() => undefined);
    }
  });
}

function buildExtensionInspector(
  web: { readonly slots: readonly { readonly name: string }[] } | undefined,
  providers: readonly { readonly token: { readonly name: string } }[],
) {
  const uiSlotNames = new Set((web?.slots ?? []).map((slot) => slot.name));
  const entityNames = new Set(providers.map((p) => p.token.name).filter((name) => name.startsWith("entity.")));
  return ({ name }: { readonly name: string }) => {
    if (uiSlotNames.has(name)) return (value: unknown) => uiExtensions(value as UiModule | readonly UiModule[]);
    return entityNames.has(name) ? entityExtensions : undefined;
  };
}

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

function buildWeb(
  getKernel: () => AppKernel,
  host: ReturnType<typeof readHost>,
  runtime: ReturnType<typeof buildRuntimeWiring>,
) {
  const isUiSlotEnabled = (owner: string): boolean => {
    const id = uiPluginIds.get(owner);
    const ws = host.current().workspaceId;
    return !id || !ws || runtime.pluginEnabled(ws, id);
  };
  return webForServe(
    true,
    {},
    getKernel,
    (listener) => host.subscribe(listener),
    isUiSlotEnabled,
    host,
    true,
    () => runtime.pluginEnabled(host.current().workspaceId, "mcp"),
    () => {
      const ws = host.current().workspaceId;
      const template = runtime.start.workspace.template(ws);
      return template && runtime.pluginEnabled(ws, template) ? template : undefined;
    },
  );
}

function buildGrants(runtime: ReturnType<typeof buildRuntimeWiring>, web: ReturnType<typeof buildWeb>) {
  return {
    [runtime.validator.manifest.id]: {},
    ...runtime.g.grants,
    ...runtime.start.grants,
    ...web?.grants,
    ...rendererGrants,
    mcp: { read: [], provide: [mcp] },
    operations: {
      read: [...runtime.g.opReads, ...runtime.start.opReads, authOperations],
      provide: runtime.opProvides,
    },
    ...PG_GRANTS,
  };
}

function buildKernel(pgUrl: string, host: ReturnType<typeof readHost>) {
  const holder: { kernel?: AppKernel } = {};
  const getKernel = (): AppKernel => {
    if (!holder.kernel) throw new Error("Kernel not initialized");
    return holder.kernel;
  };
  const runtime = buildRuntimeWiring(host, "postgres", true, {
    authProvider: { token: authOperations, owner: "auth-local", prefix: "auth" },
    initializeWorkspace: () => ensureWorkspaceDefaults(getKernel()),
    eventRegistry: () => getKernel().events(),
  });
  const web = buildWeb(getKernel, host, runtime);
  const kernel = createKernel({
    plugins: [
      ...runtime.g.plugins,
      ...runtime.start.plugins,
      runtime.ops,
      runtime.validator,
      ...rendererPlugins(),
      createMcp(),
      createPostgres({ connectionString: pgUrl, eventLog: true }),
      createPostgresAuthStorage(true),
      createLocalAuth(),
      ...(web?.plugins ?? []),
    ],
    interceptServiceCall: runtime.validator.interceptServiceCall,
    inspectExtensions: buildExtensionInspector(web, runtime.g.providers),
    grants: buildGrants(runtime, web),
  });
  holder.kernel = kernel;
  return { kernel, start: runtime.start };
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
    return ((await res.json()) as { value?: Record<string, unknown> }).value ?? {};
  };
}

export async function startInProcessRunServer(pgUrl: string): Promise<InProcessRunServer> {
  const port = await getFreePort();
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-sse-lifecycle-"));
  const restoreEnv = applyEnv(pgUrl, port, homeDir);
  const url = `http://127.0.0.1:${String(port)}`;
  const host = readHost(process.env, true);
  const { kernel, start } = buildKernel(pgUrl, host);
  await kernel.start();
  if (!kernel.health().ready) {
    await kernel.stop();
    restoreEnv();
    fs.rmSync(homeDir, { recursive: true, force: true });
    throw new Error("In-process web host failed to start");
  }
  restoreWorkspace(host, start.workspace);
  await kernel.use(marketplaceCatalog, (catalog) => catalog.catalog(host.current().signal));
  await ensureWorkspaceDefaults(kernel);
  const invoke = await createHttpInvoker(url);
  return {
    url,
    invoke,
    withStore: (fn) => kernel.use(automationStore, fn),
    stop: async () => {
      await kernel.stop();
      restoreEnv();
      fs.rmSync(homeDir, { recursive: true, force: true });
    },
  };
}
