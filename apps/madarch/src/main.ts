#!/usr/bin/env bun
import path from "node:path";
import { createKernel } from "@madarch/kernel";
import { cli, createCli, runCli } from "@madarch/plugin-cli";
import { createGraph } from "@madarch/plugin-graph";
import { createGraphOperations, graphOperations } from "@madarch/plugin-graph-operations";
import { createOperations } from "@madarch/plugin-operations";
import { createPostgres } from "@madarch/plugin-postgres";
import { createWorkspaceStore } from "@madarch/plugin-workspace";
import { buildEntityWiring, buildSeedRows } from "./entities.ts";
import { readHost, type Host } from "./host.ts";
import { createMemoryGraphStorage } from "./memory-graph.ts";
import { rendererGrants, rendererPlugins } from "./renderers.ts";
import {
  buildStartWiring,
  isServeInvocation,
  openBrowser,
  parseServeArgs,
  resolveServerUrl,
  resolveStateDir,
} from "./start-flow.ts";
import { workspaceWeb } from "./web.ts";

type AppKernel = ReturnType<typeof createKernel>;
type ObsListener = Parameters<AppKernel["observability"]["logs"]["subscribe"]>[0];

function lazyObservability(getKernel: () => AppKernel) {
  return {
    logger: (traceId: string, spanId: string) => getKernel().observability.logger(traceId, spanId),
    logs: { subscribe: (listener: ObsListener) => getKernel().observability.logs.subscribe(listener) },
    metric: (name: string) => getKernel().observability.metric(name),
  };
}

function buildGraphWiring(host: Host) {
  const resolveScope = (ctx: { workspaceId: string; principal: { id: string }; revision: string }) => ({
    graphId: ctx.workspaceId,
    subject: ctx.principal.id,
    revision: ctx.revision,
  });
  const onAccessChange = (listener: () => void) =>
    host.subscribe(() => {
      listener();
    });
  const seed = buildSeedRows(host, process.env.MADARCH_SEED);
  const entities = buildEntityWiring(resolveScope);
  return {
    plugins: [
      createGraph(createMemoryGraphStorage(seed)),
      createGraphOperations({ resolveScope, onAccessChange }),
      ...entities.plugins,
    ],
    providers: [{ token: graphOperations, owner: "graph-operations", prefix: "graph" }, ...entities.providers],
    grants: {
      "system.graph": { read: [], provide: ["graph.v1"] },
      "graph-operations": { read: ["graph.v1"], provide: [graphOperations.name] },
      ...entities.grants,
    },
    opReads: [graphOperations.name, ...entities.opReads],
  };
}

const EMPTY_WIRING = { plugins: [], providers: [], grants: {}, opReads: [] as string[] };

function compose(host: Host, pgUrl: string | undefined, serve: boolean, graphMemory: boolean): AppKernel {
  const holder: { kernel?: AppKernel } = {};
  const getKernel = (): AppKernel => {
    if (!holder.kernel) throw new Error("Kernel not initialized");
    return holder.kernel;
  };
  const g = graphMemory ? buildGraphWiring(host) : EMPTY_WIRING;
  const start = buildStartWiring(host, process.env);
  const plugins = [
    ...g.plugins,
    ...start.plugins,
    createOperations({ host, providers: [...g.providers, ...start.providers] }),
    createCli({ health: () => getKernel().health(), observability: lazyObservability(getKernel) }),
    ...rendererPlugins(),
    ...(pgUrl ? [createPostgres({ connectionString: pgUrl })] : []),
  ];
  const web = serve
    ? workspaceWeb({
        health: () => getKernel().health(),
        plugins: () => plugins.map((plugin) => plugin.manifest),
      })
    : undefined;
  if (web) plugins.push(...web.plugins);
  const kernel = createKernel({
    plugins,
    grants: {
      ...g.grants,
      ...start.grants,
      ...web?.grants,
      ...rendererGrants,
      operations: { read: [...g.opReads, ...start.opReads], provide: ["operations.v1"] },
      cli: { read: ["operations.v1"], provide: [cli.name] },
      ...(pgUrl ? { postgres: { read: [], provide: ["storage.v1"] } } : {}),
    },
  });
  holder.kernel = kernel;
  return kernel;
}

function formatOutput(result: { readonly format?: "text"; readonly output: unknown }): string {
  if (result.format === "text") return String(result.output);
  return JSON.stringify(result.output === undefined ? null : result.output);
}

async function serveApp(args: readonly string[], pgUrl: string | undefined, graphMemory: boolean): Promise<void> {
  const parsed = parseServeArgs(args);
  if (parsed.help || parsed.invalid) {
    console.log("Usage: madarch [serve] [--no-open] (MADARCH_WEB_PORT, MADARCH_WEB_HOST, MADARCH_WEB_ORIGIN)");
    process.exitCode = parsed.help ? 0 : 1;
    return;
  }
  const store = createWorkspaceStore(path.join(resolveStateDir(process.env), "workspaces.json"));
  const host = readHost(process.env, true, store.lastWorkspaceId() ?? "");
  const kernel = compose(host, pgUrl, true, graphMemory);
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

async function runApp(args: readonly string[]): Promise<void> {
  const pgUrl = process.env.MADARCH_PG_URL?.trim() || undefined;
  const graphMemory = process.env.MADARCH_GRAPH?.trim() === "memory";
  if (isServeInvocation(args)) return serveApp(args, pgUrl, graphMemory);
  const kernel = compose(readHost(process.env), pgUrl, false, graphMemory);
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

function waitForShutdown(): Promise<void> {
  return new Promise((resolve) => {
    const stop = () => {
      process.off("SIGTERM", stop);
      process.off("SIGINT", stop);
      resolve();
    };
    process.once("SIGTERM", stop);
    process.once("SIGINT", stop);
  });
}

await runApp(process.argv.slice(2));
