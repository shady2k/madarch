import { createKernel } from "@madarch/kernel";
import type { Plugin } from "@madarch/plugin-api";
import { cli, createCli, runCli } from "@madarch/plugin-cli";
import { createGraphOperations, graphOperations } from "@madarch/plugin-graph-operations";
import { createOperations } from "@madarch/plugin-operations";

type AppKernel = ReturnType<typeof createKernel>;
type ObsListener = Parameters<AppKernel["observability"]["logs"]["subscribe"]>[0];
type AccessChange = { readonly workspaceId?: string; readonly principalId?: string };
type CursorChange = { readonly graphId?: string; readonly subject?: string };
type Host = {
  current(): {
    readonly principal: { readonly id: string };
    readonly workspaceId: string;
    readonly revision: string;
    readonly permissions: readonly string[];
    readonly opaque: unknown;
    readonly signal: AbortSignal;
  };
  subscribe(listener: (change?: AccessChange) => void): () => void;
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

function mapAccessChange(change: AccessChange): CursorChange {
  return {
    ...(change.workspaceId !== undefined ? { graphId: change.workspaceId } : {}),
    ...(change.principalId !== undefined ? { subject: change.principalId } : {}),
  };
}

function makeGraphEntries(host: Host, graphPlugin: Plugin) {
  const providerPlugin = createGraphOperations({
    resolveScope: (ctx) => ({ graphId: ctx.workspaceId, subject: ctx.principal.id, revision: ctx.revision }),
    onAccessChange: (listener) =>
      host.subscribe((change) => {
        listener(change ? mapAccessChange(change) : undefined);
      }),
  });
  return {
    plugins: [graphPlugin, providerPlugin],
    providers: [{ token: graphOperations, owner: "graph-operations", prefix: "graph" }],
    grants: {
      graph: { read: [], provide: ["graph.v1"] },
      "graph-operations": { read: ["graph.v1"], provide: [graphOperations.name] },
    },
  };
}

function compose(host: Host, graphPlugin?: Plugin): AppKernel {
  const graph = graphPlugin ? makeGraphEntries(host, graphPlugin) : { plugins: [], providers: [], grants: {} };
  const holder: { kernel?: AppKernel } = {};
  const getKernel = (): AppKernel => {
    if (!holder.kernel) throw new Error("Kernel not initialized");
    return holder.kernel;
  };
  const kernel = createKernel({
    plugins: [
      ...graph.plugins,
      createOperations({ host, providers: graph.providers }),
      createCli({ health: () => getKernel().health(), observability: lazyObservability(getKernel) }),
    ],
    grants: {
      ...graph.grants,
      operations: { read: graph.providers.map((p) => p.token.name), provide: ["operations.v1"] },
      cli: { read: ["operations.v1"], provide: [cli.name] },
    },
  });
  holder.kernel = kernel;
  return kernel;
}

async function runApp(args: readonly string[]): Promise<void> {
  const kernel = compose(defaultHost());
  await kernel.start();
  try {
    const result = kernel.health().ready
      ? await kernel.use(cli, (service) => service.run(args))
      : await runCli(args, { health: () => kernel.health(), observability: kernel.observability });
    console.log(JSON.stringify(result.output));
    process.exitCode = result.exitCode;
  } finally {
    await kernel.stop();
  }
}

await runApp(process.argv.slice(2));
