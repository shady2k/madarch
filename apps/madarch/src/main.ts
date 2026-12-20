#!/usr/bin/env bun
import path from "node:path";
import { rendererGrants, rendererPlugins } from "./renderers.ts";
import { workspaceWeb } from "./web.ts";
import { createKernel } from "@madarch/kernel";
import { cli, createCli, runCli } from "@madarch/plugin-cli";
import { createGraph } from "@madarch/plugin-graph";
import { createGraphOperations, graphOperations } from "@madarch/plugin-graph-operations";
import { createPostgresGraphStorage } from "@madarch/plugin-graph-storage";
import { createMemoryGraphStorage } from "@madarch/plugin-graph-memory";
import { createMcp, mcp } from "@madarch/plugin-mcp";
import { waitForShutdown } from "./shutdown.ts";
import { runMcpApp } from "./mcp.ts";
import { createOperations } from "@madarch/plugin-operations";
import { createPostgres } from "@madarch/plugin-postgres";
import { createWorkspaceStore } from "@madarch/plugin-workspace";
import { buildEntityWiring, buildSeedRows } from "./entities.ts";
import { buildFillWiring } from "./fill.ts";
import { readHost, type Host } from "./host.ts";
import {
  buildStartWiring,
  isServeInvocation,
  openBrowser,
  parseServeArgs,
  resolveServerUrl,
  resolveStateDir,
} from "./start-flow.ts";
type AppKernel = ReturnType<typeof createKernel>;
type GraphMode = "none" | "memory" | "postgres";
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
function buildGraphWiring(host: Host, mode: "memory" | "postgres") {
  const resolveScope = (ctx: { workspaceId: string; principal: { id: string }; revision: string }) => ({
    graphId: ctx.workspaceId,
    subject: ctx.principal.id,
    revision: ctx.revision,
  });
  const onAccessChange = (listener: () => void) => host.subscribe(listener);
  const seed = buildSeedRows(host, process.env.MADARCH_SEED);
  const entities = buildEntityWiring(resolveScope, process.env.MADARCH_TEMPLATE, process.env.MADARCH_SEED);
  const fill = buildFillWiring(process.env.MADARCH_FILL_DISABLED);
  const isPg = mode === "postgres";
  const store = isPg ? createPostgresGraphStorage() : createMemoryGraphStorage(seed);
  const gOps = createGraphOperations({ resolveScope, onAccessChange });
  const storageGrant = isPg
    ? { "graph-storage-postgres": { read: ["storage.v1"], provide: ["graph.storage.v1"] } }
    : { "graph-storage-memory": { read: [], provide: ["graph.storage.v1"] } };
  return {
    plugins: [store, createGraph(), gOps, ...entities.plugins, ...fill.plugins],
    providers: [
      { token: graphOperations, owner: "graph-operations", prefix: "graph" },
      ...entities.providers,
      ...fill.providers,
    ],
    grants: {
      ...storageGrant,
      "system.graph": { read: ["graph.storage.v1"], provide: ["graph.v1"] },
      "graph-operations": { read: ["graph.v1"], provide: [graphOperations.name] },
      ...entities.grants,
      ...fill.grants,
    },
    opReads: [graphOperations.name, ...entities.opReads, ...fill.opReads],
  };
}
const EMPTY_WIRING = { plugins: [], providers: [], grants: {}, opReads: [] as string[] };
function compose(host: Host, pgUrl: string | undefined, serve: boolean, graphMode: GraphMode): AppKernel {
  const holder: { kernel?: AppKernel } = {};
  const getK = (): AppKernel => {
    if (!holder.kernel) throw new Error("Kernel not initialized");
    return holder.kernel;
  };
  const g = graphMode === "none" ? EMPTY_WIRING : buildGraphWiring(host, graphMode);
  const start = buildStartWiring(host, process.env);
  const allowReg = graphMode !== "none";
  const opOpts = { host, providers: [...g.providers, ...start.providers], allowRegistration: allowReg };
  const plugins = [
    ...g.plugins,
    ...start.plugins,
    createOperations(opOpts),
    createCli({ health: () => getK().health(), observability: lazyObservability(getK) }),
    createMcp(),
    ...rendererPlugins(),
    ...(pgUrl ? [createPostgres({ connectionString: pgUrl })] : []),
  ];
  const web = serve
    ? workspaceWeb({ health: () => getK().health(), plugins: () => plugins.map((p) => p.manifest) })
    : undefined;
  if (web) plugins.push(...web.plugins);
  const opProvide = allowReg ? ["operations.v1", "operations.registry.v1"] : ["operations.v1"];
  const grants = {
    ...g.grants,
    ...start.grants,
    ...web?.grants,
    ...rendererGrants,
    operations: { read: [...g.opReads, ...start.opReads], provide: opProvide },
    mcp: { read: ["operations.v1"], provide: [mcp.name] },
    cli: { read: ["operations.v1"], provide: [cli.name] },
    ...(pgUrl ? { postgres: { read: [], provide: ["storage.v1"] } } : {}),
  };
  return (holder.kernel = createKernel({ plugins, grants }));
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
  const store = createWorkspaceStore(path.join(resolveStateDir(process.env), "workspaces.json"));
  const host = readHost(process.env, true, store.lastWorkspaceId() ?? "");
  const kernel = compose(host, pgUrl, true, graphMode);
  try {
    await kernel.start();
    if (!kernel.health().ready) throw new Error("Web host failed to start");
    const url = resolveServerUrl(process.env);
    console.log(`madarch listening at ${url}`);
    if (parsed.open) openBrowser(url);
    await waitForShutdown();
  } finally {
    await kernel.stop();
  }
}
async function runCliApp(args: readonly string[], pgUrl: string | undefined, graphMode: GraphMode): Promise<void> {
  const kernel = compose(readHost(process.env), pgUrl, false, graphMode);
  let startFailed = false;
  try {
    try {
      await kernel.start();
    } catch {
      startFailed = true;
    }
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
  if (args[0] === "mcp") return runMcpApp(args, compose(readHost(process.env), pgUrl, false, graphMode));
  return runCliApp(args, pgUrl, graphMode);
}

await runApp(process.argv.slice(2));
