import { platformEvents, type PlatformEvents } from "@madarch/contract-queue";
import { AiError, aiFor, type Ai, type AiTool } from "@madarch/contract-ai";
import { fill, fillHandoffStore, type FillProducer, type FillSource } from "@madarch/contract-fill";
import { operationRegistry, operations, type OperationRegistry } from "@madarch/contract-operations";
import { gitSource, worktreeSource, type SourceSnapshot } from "@madarch/contract-source";
import type { Plugin, PluginContext, ServiceToken } from "@madarch/plugin-api";
import { buildFillProvider } from "./operations.ts";
import { createFillService } from "./orchestrator.ts";
import { createConnections, type ConnectionOptions } from "./connections.ts";
import type { AnyProducer } from "@madarch/fill-plan";
const AGENT_AI = aiFor("fill.agent");
type ResolveSrc = (
  source: FillSource,
  signal: AbortSignal,
  consumers: readonly string[],
  workspace: string,
) => Promise<SourceSnapshot>;
const fillChanged = {
  slot: "event",
  id: "fill.changed",
  locales: { en: { title: "Fill status changed" }, ru: { title: "Статус Fill изменился" } },
  eventVersion: "1.0.0",
  triggerable: false,
  payloadSchema: { type: "object", properties: {}, additionalProperties: false },
} as const;
type Opts = {
  live?: boolean;
  onProgress?: (runId: string, event: import("@madarch/contract-fill").FillPlanEvent) => Promise<void>;
  prepareStatement?: NonNullable<Parameters<typeof createFillService>[0]["prepareStatement"]>;
  sourceRoot?: string;
  connections?: ConnectionOptions;
  readTools?: readonly AiTool[];
  resolveSource?: ResolveSrc;
  requiredProducerTokens?: readonly ServiceToken<FillProducer>[];
  producerTokens?: readonly ServiceToken<FillProducer>[];
  agentToken?: ServiceToken<FillProducer>;
  producers?: readonly AnyProducer[];
  now?: () => string;
  producerEnabled?: (workspaceId: string, producerId: string) => boolean;
  resolveContentLanguage?: (ws: string) => string | undefined;
  persistHandoffs?: boolean;
  handoffStore?: import("@madarch/contract-fill").FillHandoffStore;
  runDeterministic?: <T>(producerId: string, fn: () => Promise<T>) => Promise<T>;
};
function sourceResolver(o: Opts, ctx: PluginContext): ResolveSrc | undefined {
  if (!o.sourceRoot) return o.resolveSource;
  const git = ctx.get(gitSource);
  if (!git) throw new Error("Missing fill source providers");
  return (source, signal, consumers) => git.snapshot({ ...source, consumers }, signal);
}
function collectProducers(o: Opts, ctx: PluginContext): AnyProducer[] {
  const toks = [...(o.producerTokens ?? []), ...(o.requiredProducerTokens ?? [])];
  const agent = o.agentToken ? ctx.get(o.agentToken) : undefined;
  return [...toks.flatMap((t) => ctx.get(t) ?? []), ...(agent ? [agent] : []), ...(o.producers ?? [])];
}
function connectionsFor(o: Opts, ctx: PluginContext) {
  if (!o.connections) return undefined;
  const git = ctx.get(gitSource);
  const folder = ctx.get(worktreeSource);
  if (!git || !folder) throw new Error("Missing source connectors");
  return createConnections(
    o.connections,
    new Map([
      [gitSource.name, git],
      [worktreeSource.name, folder],
    ]),
  );
}
type Connections = ReturnType<typeof connectionsFor>;
function resolver(legacy: ResolveSrc | undefined, connections: Connections): ResolveSrc | undefined {
  if (!connections) return legacy;
  return (source, signal, consumers, ws) => {
    if (source.connectionId) return connections.snapshot(ws, source.connectionId, { ...source, consumers }, signal);
    return legacy
      ? legacy(source, signal, consumers, ws)
      : Promise.reject(new Error("Connect and select a source first"));
  };
}
function register(
  ctx: PluginContext,
  reg: OperationRegistry,
  svc: ReturnType<typeof createFillService>,
  root: string | undefined,
  connections: Connections,
  ac: AbortController,
) {
  const off = reg.register(buildFillProvider(svc, root, Boolean(connections)), { owner: "fill", prefix: "fill" });
  const offConnections =
    connections && reg.register(connections.provider, { owner: "connections", prefix: "connections" });
  ctx.effect(() => () => {
    if (offConnections) offConnections();
    ac.abort(new Error("Fill plugin stopped"));
    off();
  });
}
type ManifestCapability = Plugin["manifest"]["requires"][number];

function fillRequires(o: Opts): ManifestCapability[] {
  const tokens: ManifestCapability[] = [operations, operationRegistry, ...(o.requiredProducerTokens ?? [])];
  if (o.sourceRoot || o.connections) tokens.push(gitSource);
  if (o.connections) tokens.push(worktreeSource);
  if (o.persistHandoffs) tokens.push(fillHandoffStore);
  return tokens;
}
export function createFill(o: Opts = {}): Plugin {
  const ag = o.agentToken;
  const requires = fillRequires(o);
  const optional: ManifestCapability[] = [...(o.producerTokens ?? [])];
  if (ag) optional.push(ag, AGENT_AI);
  optional.push(...liveRequirements(o.live));
  const setup: Plugin["setup"] = (ctx) => {
    setupFill(o, ctx);
  };
  if (o.live) {
    return {
      manifest: {
        version: "0.1.0",
        id: "platform.fill",
        requires,
        optional,
        provides: [{ ...fill, extensions: [fillChanged] }],
      },
      setup,
    };
  }
  return {
    manifest: { version: "0.1.0", id: "platform.fill", requires, optional, provides: [fill] },
    setup,
  };
}

const liveRequirements = (live?: boolean) => (live ? [platformEvents] : []);
const lazyAi = (ctx: PluginContext): Ai =>
  Object.freeze<Ai>({
    open: (i, signal) => {
      const svc = ctx.get(AGENT_AI);
      if (!svc) throw new AiError("provider_unavailable", "AI runtime unavailable");
      return svc.open(i, signal);
    },
    isAvailable: (workspaceId, signal) => {
      const svc = ctx.get(AGENT_AI);
      if (!svc) return Promise.resolve(false);
      return svc.isAvailable ? svc.isAvailable(workspaceId, signal) : Promise.resolve(true);
    },
  });
function changeNotifier(events: PlatformEvents | undefined, signal: AbortSignal) {
  return events
    ? (workspaceId: string) =>
        events.emit(
          {
            id: crypto.randomUUID(),
            workspaceId,
            topic: fillChanged.id,
            version: fillChanged.eventVersion,
            payload: {},
          },
          signal,
        )
    : undefined;
}
function setupFill(o: Opts, ctx: PluginContext) {
  const [ops, reg] = [ctx.get(operations), ctx.get(operationRegistry)];
  if (!ops || !reg) throw new Error("Missing operations");
  const [ac, ai] = [new AbortController(), o.agentToken ? lazyAi(ctx) : undefined];
  const now = o.now ?? (() => new Date().toISOString());
  const producers = collectProducers(o, ctx);
  const connections = connectionsFor(o, ctx);
  const resolveSource = resolver(sourceResolver(o, ctx), connections);
  const [lang, readTools] = [o.resolveContentLanguage, o.readTools ?? []];
  const events = o.live ? ctx.get(platformEvents) : undefined;
  const svc = createFillService({
    changed: changeNotifier(events, ac.signal),
    ops,
    prepareStatement: o.prepareStatement,
    producers,
    lifecycle: ac.signal,
    now,
    ai,
    readTools,
    lang,
    resolveSource,
    onProgress: o.onProgress,
    producerEnabled: o.producerEnabled,
    handoffStore: handoffStoreFor(o, ctx),
    runDeterministic: o.runDeterministic,
  });
  register(ctx, reg, svc, o.sourceRoot, connections, ac);
  ctx.provide(fill, svc);
}

function handoffStoreFor(options: Opts, ctx: PluginContext) {
  return options.persistHandoffs ? ctx.get(fillHandoffStore) : options.handoffStore;
}
