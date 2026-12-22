#!/usr/bin/env bun
import { marketplaceCatalog } from "@madarch/contract-marketplace";
import { rendererGrants, rendererPlugins } from "./renderers.ts";
import { collectPrebuiltUi, webForServe } from "./web.ts";
import { OPTIONAL_UI_SLOTS } from "./web-plugins.ts";
import { builtinCatalogOption } from "./catalog-macro.ts" with { type: "macro" };
import { prebuiltWebOption } from "./ui-bundle-macro.ts" with { type: "macro" };
import { createKernel } from "@madarch/kernel";
import { cli, createCli, runCli } from "@madarch/plugin-cli";
import { createMcp, mcp } from "@madarch/plugin-mcp";
import { waitForShutdown } from "./shutdown.ts";
import { runMcpApp } from "./mcp.ts";
import { createNetwork } from "@madarch/plugin-network";
import { createPostgres } from "@madarch/plugin-postgres";
import { buildAiWiring } from "./ai.ts";
import { createWebhooks, webhooks } from "@madarch/plugin-webhooks";
import { buildRuntimeWiring } from "./graph-wiring.ts";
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
function lazyObservability(getKernel: () => AppKernel) {
  return {
    logger: (traceId: string, spanId: string) => getKernel().observability.logger(traceId, spanId),
    logs: {
      subscribe: (listener: Parameters<AppKernel["observability"]["logs"]["subscribe"]>[0]) =>
        getKernel().observability.logs.subscribe(listener),
    },
    metric: (name: string) => getKernel().observability.metric(name),
  };
}
function requireKernel(kernel: AppKernel | undefined): AppKernel {
  if (!kernel) throw new Error("Kernel not initialized");
  return kernel;
}
function webhooksWiring(raw: string | undefined) {
  if (raw?.trim() !== "1") return { enabled: false, plugins: [], grants: {} };
  return {
    enabled: true,
    plugins: [createNetwork(), createWebhooks({ routes: {}, subscriptions: [] })],
    grants: {
      network: { read: [], provide: ["network"] },
      webhooks: { read: ["network"], provide: [webhooks.name] },
    },
  };
}
function optionalWiring(host: Host, pgUrl: string | undefined, env: NodeJS.ProcessEnv) {
  const telemetry = telemetryWiring(env.MADARCH_TELEMETRY_FILE);
  const ai = buildAiWiring(host, pgUrl, env);
  const hook = webhooksWiring(env.MADARCH_WEBHOOKS);
  const base = {
    plugins: [...telemetry.plugins, ...ai.plugins, ...hook.plugins],
    grants: { ...telemetry.grants, ...ai.grants, ...hook.grants },
  };
  return { webhooksEnabled: hook.enabled, ...withTranslation(base) };
}
async function verifyWebhooks(kernel: AppKernel, enabled: boolean): Promise<void> {
  if (enabled && kernel.health().ready) await kernel.use(webhooks, () => undefined);
}
function compose(host: Host, pgUrl: string | undefined, serve: boolean, graphMode: GraphMode) {
  const holder: { kernel?: AppKernel } = {};
  const getKernel = (): AppKernel => requireKernel(holder.kernel);
  const { g, start, ops, opProvides } = buildRuntimeWiring(host, graphMode, serve, BUILTIN_CATALOG_OPT);
  const extra = optionalWiring(host, pgUrl, process.env);
  const plugins = [
    ...extra.plugins,
    ...g.plugins,
    ...start.plugins,
    ops,
    createCli({ health: () => getKernel().health(), observability: lazyObservability(getKernel) }),
    createMcp(),
    ...rendererPlugins(),
    ...(pgUrl ? [createPostgres({ connectionString: pgUrl })] : []),
  ];
  const isUiSlotEnabled = (owner: string): boolean =>
    !OPTIONAL_UI_SLOTS.has(owner) || (start.workspace.enabledPlugins(host.current().workspaceId)?.has(owner) ?? true);
  const web = webForServe(serve, COMPILED_WEB, getKernel, (l) => host.subscribe(l), plugins, isUiSlotEnabled);
  plugins.push(...(web?.plugins ?? []));
  const kernel = createKernel({
    plugins,
    grants: {
      ...extra.grants,
      ...g.grants,
      ...start.grants,
      ...web?.grants,
      ...rendererGrants,
      operations: {
        read: [...g.opReads, ...start.opReads],
        provide: opProvides,
      },
      mcp: { read: ["operations"], provide: [mcp.name] },
      cli: { read: ["operations"], provide: [cli.name] },
      ...(pgUrl ? { postgres: { read: [], provide: ["storage"] } } : {}),
    },
  });
  holder.kernel = kernel;
  return { kernel, webhooksEnabled: extra.webhooksEnabled };
}
function formatOutput(result: { readonly format?: "text"; readonly output: unknown }): string {
  if (result.format === "text") return String(result.output);
  return JSON.stringify(result.output === undefined ? null : result.output);
}
async function serveApp(args: readonly string[], pgUrl: string | undefined, graphMode: GraphMode): Promise<void> {
  const parsed = parseServeArgs(args);
  if (parsed.help || parsed.invalid) {
    console.log("Usage: madarch [serve] [--no-open] (MADARCH_WEB_PORT, MADARCH_WEB_HOST, MADARCH_WEB_ORIGIN)");
    process.exitCode = parsed.help ? 0 : 1;
    return;
  }
  const host = readHost(process.env, true);
  const { kernel, webhooksEnabled } = compose(host, pgUrl, true, graphMode);
  try {
    await kernel.start();
    if (!kernel.health().ready) throw new Error("Web host failed to start");
    await kernel.use(marketplaceCatalog, (catalog) => catalog.catalog(host.current().signal));
    await verifyWebhooks(kernel, webhooksEnabled);
    const url = resolveServerUrl(process.env);
    console.log(`madarch listening at ${url}`);
    if (parsed.open) openBrowser(url);
    await waitForShutdown();
  } finally {
    await kernel.stop();
  }
}
async function runCliApp(args: readonly string[], pgUrl: string | undefined, graphMode: GraphMode): Promise<void> {
  const { kernel, webhooksEnabled } = compose(readHost(process.env), pgUrl, false, graphMode);
  let startFailed = false;
  try {
    try {
      await kernel.start();
    } catch {
      startFailed = true;
    }
    if (!startFailed) await verifyWebhooks(kernel, webhooksEnabled);
    const diag = { health: () => kernel.health(), observability: kernel.observability };
    const result =
      !startFailed && kernel.health().ready
        ? await kernel.use(cli, (service) => service.run(args))
        : await runCli(args, diag);
    console.log(formatOutput(result));
    process.exitCode = result.exitCode;
  } finally {
    await kernel.stop();
  }
}
async function runApp(args: readonly string[]): Promise<void> {
  const pgUrl = process.env.MADARCH_PG_URL?.trim() || undefined;
  let graphMode: GraphMode;
  try {
    graphMode = resolveGraphMode(pgUrl, process.env.MADARCH_GRAPH?.trim());
  } catch (error) {
    console.log(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
    process.exitCode = 1;
    return;
  }
  if (isServeInvocation(args)) return serveApp(args, pgUrl, graphMode);
  if (args[0] === "mcp") return runMcpApp(args, compose(readHost(process.env), pgUrl, false, graphMode).kernel);
  return runCliApp(args, pgUrl, graphMode);
}
const cliArgs = process.argv.slice(2);
await (isCollectUi(cliArgs) ? collectPrebuiltUi() : runApp(cliArgs));
