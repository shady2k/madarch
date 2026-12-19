import { createKernel } from "@madarch/kernel";
import type { Plugin } from "@madarch/plugin-api";
import {
  archifyRenderer,
  createRendererRegistry,
  likec4Renderer,
  mermaidRenderer,
  renderer,
  type RendererRegistry,
} from "@madarch/contract-renderer";
import { cli, createCli, runCli } from "@madarch/plugin-cli";
import { createOperations } from "@madarch/plugin-operations";
import { createPostgres } from "@madarch/plugin-postgres";
import { createWeb } from "@madarch/plugin-web";
import { createArchify } from "@madarch/plugin-archify";
import { createLikeC4 } from "@madarch/plugin-likec4";
import { createMermaid } from "@madarch/plugin-mermaid";

type AppKernel = ReturnType<typeof createKernel>;
type ObsListener = Parameters<AppKernel["observability"]["logs"]["subscribe"]>[0];
type Host = {
  current(): {
    readonly principal: { readonly id: string };
    readonly workspaceId: string;
    readonly revision: string;
    readonly permissions: readonly string[];
    readonly opaque: unknown;
    readonly signal: AbortSignal;
  };
  subscribe(listener: () => void): () => void;
};

function defaultHost(): Host {
  const signal = new AbortController().signal;
  const access = { principal: { id: "" }, workspaceId: "", revision: "", permissions: [], opaque: undefined, signal };
  return { current: () => access, subscribe: () => () => {} };
}

function lazyObservability(getKernel: () => AppKernel) {
  return {
    logger: (traceId: string, spanId: string) => getKernel().observability.logger(traceId, spanId),
    logs: { subscribe: (listener: ObsListener) => getKernel().observability.logs.subscribe(listener) },
    metric: (name: string) => getKernel().observability.metric(name),
  };
}

function createRendererHost(): Plugin {
  return {
    manifest: {
      id: "renderer-registry",
      requires: [],
      optional: [mermaidRenderer.name, likec4Renderer.name, archifyRenderer.name],
      provides: [renderer.name],
    },
    setup(ctx) {
      const registry: RendererRegistry = createRendererRegistry([
        ctx.get(mermaidRenderer),
        ctx.get(likec4Renderer),
        ctx.get(archifyRenderer),
      ]);
      ctx.provide(renderer, registry);
    },
  };
}

function createWebPlugin(getKernel: () => AppKernel, plugins: readonly Plugin[]): Plugin {
  return createWeb({
    health: () => getKernel().health(),
    plugins: () => plugins.map((plugin) => plugin.manifest),
    port: Number(process.env.MADARCH_WEB_PORT ?? 7823),
    hostname: process.env.MADARCH_WEB_HOST ?? "127.0.0.1",
    ...(process.env.MADARCH_WEB_ORIGIN ? { origin: process.env.MADARCH_WEB_ORIGIN } : {}),
  });
}

function compose(host: Host, serve: boolean, pgUrl: string | undefined): AppKernel {
  const holder: { kernel?: AppKernel } = {};
  const getKernel = (): AppKernel => {
    if (!holder.kernel) throw new Error("Kernel not initialized");
    return holder.kernel;
  };
  const plugins = [
    createOperations({ host, providers: [] }),
    createCli({ health: () => getKernel().health(), observability: lazyObservability(getKernel) }),
    createMermaid(),
    createLikeC4(),
    createArchify(),
    createRendererHost(),
    ...(pgUrl ? [createPostgres({ connectionString: pgUrl })] : []),
  ];
  if (serve) plugins.push(createWebPlugin(getKernel, plugins));
  const kernel = createKernel({
    plugins,
    grants: {
      operations: { read: [], provide: ["operations.v1"] },
      cli: { read: ["operations.v1"], provide: [cli.name] },
      mermaid: { read: [], provide: [mermaidRenderer.name] },
      likec4: { read: [], provide: [likec4Renderer.name] },
      archify: { read: ["operations.v1", "graph.v1"], provide: [archifyRenderer.name] },
      "renderer-registry": {
        read: [mermaidRenderer.name, likec4Renderer.name, archifyRenderer.name],
        provide: [renderer.name],
      },
      ...(pgUrl ? { postgres: { read: [], provide: ["storage.v1"] } } : {}),
      web: { read: ["operations.v1"], provide: [] },
    },
  });
  holder.kernel = kernel;
  return kernel;
}

function formatOutput(result: { readonly format?: "text"; readonly output: unknown }): string {
  if (result.format === "text") return String(result.output);
  return JSON.stringify(result.output === undefined ? null : result.output);
}

function showServeUsage(args: readonly string[]): boolean {
  if (args.length <= 1) return false;
  console.log("Usage: madarch serve (MADARCH_WEB_PORT, MADARCH_WEB_HOST, MADARCH_WEB_ORIGIN)");
  process.exitCode = args.length === 2 && args[1] === "--help" ? 0 : 1;
  return true;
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

async function runCliMode(kernel: AppKernel, args: readonly string[], startFailed: boolean): Promise<void> {
  const diag = { health: () => kernel.health(), observability: kernel.observability };
  const ready = !startFailed && kernel.health().ready;
  const result = ready ? await kernel.use(cli, (service) => service.run(args)) : await runCli(args, diag);
  console.log(formatOutput(result));
  process.exitCode = result.exitCode;
}

async function serveUntilShutdown(kernel: AppKernel, startFailed: boolean): Promise<void> {
  if (startFailed || !kernel.health().ready) throw new Error("Web host failed to start");
  await waitForShutdown();
}

async function runApp(args: readonly string[]): Promise<void> {
  const serve = args[0] === "serve";
  if (serve && showServeUsage(args)) return;
  const pgUrl = process.env.MADARCH_PG_URL?.trim() || undefined;
  const kernel = compose(defaultHost(), serve, pgUrl);
  let startFailed = false;
  try {
    try {
      await kernel.start();
    } catch {
      startFailed = true;
    }
    if (serve) {
      await serveUntilShutdown(kernel, startFailed);
      return;
    }
    await runCliMode(kernel, args, startFailed);
  } finally {
    await kernel.stop();
  }
}

await runApp(process.argv.slice(2));
