import { rendererGrants, rendererPlugins } from "./renderers.ts";
import { workspaceWeb } from "./web.ts";
import { createKernel } from "@madarch/kernel";
import { cli, createCli, runCli } from "@madarch/plugin-cli";
import { createOperations } from "@madarch/plugin-operations";
import { createPostgres } from "@madarch/plugin-postgres";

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

function compose(host: Host, pgUrl: string | undefined, serve: boolean): AppKernel {
  const holder: { kernel?: AppKernel } = {};
  const getKernel = (): AppKernel => {
    if (!holder.kernel) throw new Error("Kernel not initialized");
    return holder.kernel;
  };
  const plugins = [
    createOperations({ host, providers: [] }),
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
      ...web?.grants,
      ...rendererGrants,
      operations: { read: [], provide: ["operations.v1"] },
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

async function serveApp(args: readonly string[], pgUrl: string | undefined): Promise<void> {
  if (args.length > 1) {
    console.log("Usage: madarch serve (MADARCH_WEB_PORT, MADARCH_WEB_HOST, MADARCH_WEB_ORIGIN)");
    process.exitCode = args.length === 2 && args[1] === "--help" ? 0 : 1;
    return;
  }
  const kernel = compose(defaultHost(), pgUrl, true);
  try {
    await kernel.start();
    if (!kernel.health().ready) throw new Error("Web host failed to start");
    await waitForShutdown();
  } finally {
    await kernel.stop();
  }
}

async function runApp(args: readonly string[]): Promise<void> {
  const pgUrl = process.env.MADARCH_PG_URL?.trim() || undefined;
  if (args[0] === "serve") return serveApp(args, pgUrl);
  const kernel = compose(defaultHost(), pgUrl, false);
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
