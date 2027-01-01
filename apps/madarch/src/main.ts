#!/usr/bin/env bun
import { platformEvents } from "@madarch/contract-queue";
import { uiExtensions, type UiModule } from "@madarch/contract-ui";
import { entityExtensions } from "@madarch/entity-runtime";
import { network } from "@madarch/contract-network";
import { eventLog } from "@madarch/contract-event-log";
import { mcp } from "@madarch/contract-mcp";
import {
  auth,
  authStore,
  pairingRequested,
  pairingResolved,
  requestRejected,
  tokenRejected,
  tokensChanged,
} from "@madarch/contract-auth";
import { defineOperation, operations, type Operations } from "@madarch/contract-operations";
import { DEV_WORKSPACE_PRESET } from "@madarch/plugin-dev-workspace";
import { marketplaceCatalog } from "@madarch/contract-marketplace";
import { rendererGrants, rendererPlugins } from "./renderers.ts";
import { catalogDependenciesGrants, createCatalogDependenciesPlugin } from "./catalog-dependencies.ts";
import { collectPrebuiltUi, webForServe } from "./web.ts";
import { builtinCatalogOption } from "./catalog-macro.ts" with { type: "macro" };
import { prebuiltWebOption } from "./ui-bundle-macro.ts" with { type: "macro" };
import { createKernel } from "@madarch/kernel";
import { waitForShutdown } from "./shutdown.ts";
import { createMcp } from "@madarch/plugin-mcp";
import { runClient } from "./client.ts";
import { authOperations, createLocalAuth } from "@madarch/plugin-auth-local";
import { createPostgresAuthStorage } from "@madarch/plugin-auth-storage";
import { createPostgres, storageGrant } from "@madarch/plugin-postgres";
import { buildAiWiring } from "./ai.ts";
import { createWebhooks, webhooks } from "@madarch/plugin-webhooks";
import { buildRuntimeWiring, restoreWorkspace } from "./graph-wiring.ts";
import { purgeWorkspaceRowsInTx, type WorkspaceSqlTx } from "./workspace-cleanup.ts";
import { readHost, type Host } from "./host.ts";
import { isServeInvocation, openBrowser, parseServeArgs, resolveServerUrl } from "./start-flow.ts";
import { telemetryWiring } from "./telemetry.ts";
import { withTranslation } from "./translation.ts";
type AppKernel = ReturnType<typeof createKernel>;
type GraphMode = "none" | "memory" | "postgres";
const COMPILED_WEB = prebuiltWebOption();
const COMPILED_CATALOG = builtinCatalogOption().builtin;
const BUILTIN_CATALOG_OPT = COMPILED_CATALOG ? { builtinCatalog: COMPILED_CATALOG } : undefined;
const isCollectUi = (args: readonly string[]): boolean =>
  !COMPILED_WEB.prebuilt && args.length === 1 && args[0] === "--collect-prebuilt-ui";
function resolveGraphMode(pgUrl: string | undefined, graphEnv: string | undefined): GraphMode {
  const wantMemory = graphEnv === "memory";
  if (pgUrl && wantMemory) throw new Error("Cannot combine MADARCH_PG_URL with MADARCH_GRAPH=memory");
  if (pgUrl) return "postgres";
  return wantMemory ? "memory" : "none";
}
function requireKernel(kernel: AppKernel | undefined): AppKernel {
  if (!kernel) throw new Error("Kernel not initialized");
  return kernel;
}
function webhooksWiring(raw: string | undefined, journal: boolean, enabled: (workspaceId: string) => boolean) {
  if (raw?.trim() !== "1") return { enabled: false, plugins: [], grants: {} };
  const plugin = createWebhooks({ routes: {}, subscriptions: [], journal, workspaceEnabled: enabled });
  return {
    enabled: true,
    plugins: [plugin],
    grants: { webhooks: { read: [network, ...(journal ? [eventLog] : [])], provide: plugin.manifest.provides } },
  };
}
function optionalWiring(
  host: Host,
  pgUrl: string | undefined,
  env: NodeJS.ProcessEnv,
  webhooksEnabled: (workspace: string) => boolean,
) {
  const telemetry = telemetryWiring(env.MADARCH_TELEMETRY_FILE);
  const ai = buildAiWiring(host, pgUrl, env);
  const hook = webhooksWiring(env.MADARCH_WEBHOOKS, Boolean(pgUrl), webhooksEnabled);
  const base = {
    plugins: [...telemetry.plugins, ...ai.plugins, ...hook.plugins],
    grants: { ...telemetry.grants, ...ai.grants, ...hook.grants },
  };
  return { webhooksEnabled: hook.enabled, ...withTranslation(base) };
}
async function verifyWebhooks(kernel: AppKernel, enabled: boolean): Promise<void> {
  if (enabled && kernel.health().ready) await kernel.use(webhooks, () => undefined);
}
const postgresGrants = (live: boolean) =>
  live
    ? {
        grants: {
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
        },
      }
    : {
        grants: {
          postgres: { read: [], provide: [storageGrant, eventLog] },
          "auth-storage-postgres": { read: [storageGrant], provide: [authStore] },
          "auth-local": { read: [authStore], provide: [auth, authOperations] },
        },
      };
const postgresPlugins = (pgUrl: string | undefined, live: boolean) =>
  pgUrl
    ? [createPostgres({ connectionString: pgUrl, eventLog: true }), createPostgresAuthStorage(live), createLocalAuth()]
    : [];
const ensureDefaultsOperations = [
  defineOperation<Record<string, never>, undefined>("data-query.ensure-defaults", () => undefined),
  defineOperation<Record<string, never>, undefined>("automation.rule.ensure-defaults", () => undefined),
] as const;
const devSeedOperation = defineOperation<{ requestId: string }, { outcome?: string }>("dev.seed", (raw) =>
  raw && typeof raw === "object" ? (raw as { outcome?: string }) : {},
);
export async function ensureWorkspaceDefaults(kernel: AppKernel): Promise<void> {
  try {
    await kernel.use(operations, async (api) => {
      for (const op of ensureDefaultsOperations) {
        if (api.describe(op.name))
          await op.call(api, {}).catch((error: unknown) => {
            console.warn(`Could not run ${op.name}`, error);
          });
      }
    });
  } catch (error) {
    console.warn("Could not prepare workspace defaults", error);
  }
}
function runtimePlugins(
  runtime: ReturnType<typeof buildRuntimeWiring>,
  extra: ReturnType<typeof optionalWiring>,
  serve: boolean,
  pgUrl: string | undefined,
) {
  return [
    ...extra.plugins,
    ...runtime.g.plugins,
    ...runtime.start.plugins,
    runtime.ops,
    runtime.validator,
    ...rendererPlugins(),
    ...(serve ? [createMcp()] : []),
    ...postgresPlugins(pgUrl, serve),
  ];
}
function composeWeb(
  serve: boolean,
  getKernel: () => AppKernel,
  host: Host,
  composition: ReturnType<typeof buildRuntimeWiring>["composition"],
  pg: boolean,
  activeTemplate: () => string | undefined,
) {
  return webForServe(
    serve,
    COMPILED_WEB,
    getKernel,
    (l) => host.subscribe(l),
    (slotOwner) => composition.web.isUiSlotEnabled(slotOwner),
    host,
    pg,
    () => composition.web.isMcpEnabled(),
    () => composition.web.activeTemplate(activeTemplate()),
  );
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
const authProviderOption = (enabled: boolean) =>
  enabled ? { authProvider: { token: authOperations, owner: "auth-local", prefix: "auth" } } : {};
const deleteWorkspaceOption = (graphMode: GraphMode) =>
  graphMode === "postgres"
    ? {
        onBeforeDeleteWorkspace: async (tx: WorkspaceSqlTx, removedIds: readonly string[]) => {
          for (const id of removedIds) await purgeWorkspaceRowsInTx(tx, id);
        },
      }
    : {};

const buildRuntimeOptions = (
  seedOpts: ReturnType<typeof memorySeed>["options"],
  pgUrl: string | undefined,
  serve: boolean,
  graphMode: GraphMode,
  getKernel: () => AppKernel,
) => ({
  ...BUILTIN_CATALOG_OPT,
  ...seedOpts,
  ...authProviderOption(Boolean(pgUrl) && serve),
  initializeWorkspace: () => ensureWorkspaceDefaults(getKernel()),
  ...deleteWorkspaceOption(graphMode),
  eventRegistry: () => getKernel().events(),
  admitSelection: (ids: ReadonlySet<string>) => {
    getKernel().validateSelection(ids);
  },
});
function entityAdmission(validate: ReturnType<typeof buildRuntimeWiring>["validateEntitySelection"]) {
  return (ids: readonly string[]) => {
    validate?.(new Set(ids.map((id) => (id.startsWith("system.entity.") ? id.slice("system.entity.".length) : id))));
  };
}
export function compose(host: Host, pgUrl: string | undefined, serve: boolean, graphMode: GraphMode) {
  const holder: { kernel?: AppKernel } = {};
  const getKernel = (): AppKernel => requireKernel(holder.kernel);
  const seed = memorySeed(host, graphMode);
  const runtimeOptions = buildRuntimeOptions(seed.options, pgUrl, serve, graphMode, getKernel);
  const runtime = buildRuntimeWiring(host, graphMode, serve, runtimeOptions);
  const { g, start, opProvides } = runtime;
  const extra = optionalWiring(host, pgUrl, process.env, (id) => runtime.pluginEnabled(id, "webhooks"));
  const tpl = () => start.workspace.template(host.current().workspaceId);
  const plugins = [
    ...runtimePlugins(runtime, extra, serve, pgUrl),
    createCatalogDependenciesPlugin(() => runtime.composition.web.activeTemplate(tpl())),
  ];
  const web = composeWeb(serve, getKernel, host, runtime.composition, Boolean(pgUrl), tpl);
  const kernel = createKernel({
    plugins: [...plugins, ...(web?.plugins ?? [])],
    admissionValidators: [entityAdmission(runtime.validateEntitySelection)],
    interceptServiceCall: runtime.validator.interceptServiceCall,
    inspectExtensions: buildExtensionInspector(web, g.providers),
    grants: {
      [runtime.validator.manifest.id]: {},
      ...extra.grants,
      ...g.grants,
      ...start.grants,
      ...web?.grants,
      ...rendererGrants,
      ...catalogDependenciesGrants,
      ...(serve ? { mcp: { read: [], provide: [mcp] } } : {}),
      operations: {
        read: [...g.opReads, ...start.opReads, ...(runtimeOptions.authProvider ? [authOperations] : [])],
        provide: opProvides,
      },
      ...(pgUrl ? postgresGrants(serve).grants : {}),
    },
  });
  holder.kernel = kernel;
  return { kernel, seed: seed.run, webhooksEnabled: extra.webhooksEnabled, start };
}
function memorySeed(host: Host, graphMode: GraphMode) {
  const enabled = graphMode === "memory" && process.env.MADARCH_SEED?.trim().toLowerCase() === "dev-workspace";
  const lifetime = new AbortController();
  let invoke: Operations["invoke"] | undefined;
  const startup = {
    host: {
      subscribe: (listener: Parameters<Host["subscribe"]>[0]) => host.subscribe(listener),
      current: () => ({
        ...host.current(),
        principal: { id: "system:dev-seed" },
        permissions: DEV_WORKSPACE_PRESET.permissions,
        signal: lifetime.signal,
      }),
    },
    bind: (call: Operations["invoke"]) => {
      invoke = call;
    },
  };
  return {
    options: enabled ? { startup } : {},
    run: async () => {
      try {
        if (!enabled || !host.current().workspaceId) return;
        const result = invoke ? await devSeedOperation.call({ invoke }, { requestId: "startup" }) : undefined;
        if (result?.outcome !== "committed") throw new Error("Dev workspace seed did not complete");
      } finally {
        lifetime.abort();
      }
    },
  };
}
async function serveApp(args: readonly string[], pgUrl: string | undefined, graphMode: GraphMode): Promise<void> {
  const parsed = parseServeArgs(args);
  if (parsed.help || parsed.invalid) {
    console.log("Usage: madarch [serve] [--no-open] (MADARCH_WEB_PORT, MADARCH_WEB_HOST, MADARCH_WEB_ORIGIN)");
    process.exitCode = parsed.help ? 0 : 1;
    return;
  }
  const host = readHost(process.env, true);
  const { kernel, seed, webhooksEnabled, start } = compose(host, pgUrl, true, graphMode);
  try {
    await kernel.start();
    if (!kernel.health().ready) throw new Error("Web host failed to start");
    restoreWorkspace(host, start.workspace);
    await kernel.use(marketplaceCatalog, (catalog) => catalog.catalog(host.current().signal));
    await seed();
    if (host.current().workspaceId) await ensureWorkspaceDefaults(kernel);
    await verifyWebhooks(kernel, webhooksEnabled);
    const url = resolveServerUrl(process.env);
    console.log(`madarch listening at ${url}`);
    if (parsed.open) openBrowser(url);
    await waitForShutdown();
  } finally {
    await kernel.stop();
  }
}
async function runApp(args: readonly string[]): Promise<void> {
  if (!isServeInvocation(args)) return runClient(args);
  if (args.includes("--json")) {
    console.error("serve does not support --json. Run madarch serve --help for usage.");
    process.exitCode = 1;
    return;
  }
  const pgUrl = process.env.MADARCH_PG_URL?.trim() || undefined;
  let graphMode: GraphMode;
  try {
    graphMode = resolveGraphMode(pgUrl, process.env.MADARCH_GRAPH?.trim());
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
    return;
  }
  return serveApp(args, pgUrl, graphMode);
}
if (import.meta.main) {
  const cliArgs = process.argv.slice(2);
  await (isCollectUi(cliArgs) ? collectPrebuiltUi() : runApp(cliArgs));
}
