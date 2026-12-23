import { aiFor, type AiTool } from "@madarch/contract-ai";
import { fill, type FillAgentProducer, type FillProducer, type FillSource } from "@madarch/contract-fill";
import { operationRegistry, operations } from "@madarch/contract-operations";
import { gitSource, type SourceSnapshot } from "@madarch/contract-source";
import type { Plugin, PluginContext, ServiceToken } from "@madarch/plugin-api";
import { buildFillProvider } from "./operations.ts";
import { createFillService } from "./orchestrator.ts";
import type { AnyProducer } from "@madarch/fill-plan";
const AGENT_AI = aiFor("fill.agent");
type ResolveSrc = (source: FillSource, signal: AbortSignal, consumers: readonly string[]) => Promise<SourceSnapshot>;
type Opts = {
  sourceRoot?: string;
  readTools?: readonly AiTool[];
  resolveSource?: ResolveSrc;
  requiredProducerTokens?: readonly ServiceToken<FillProducer>[];
  producerTokens?: readonly ServiceToken<FillProducer>[];
  agentToken?: ServiceToken<FillAgentProducer>;
  producers?: readonly AnyProducer[];
  now?: () => string;
  producerEnabled?: (workspaceId: string, producerId: string) => boolean;
  resolveContentLanguage?: (ws: string) => string | undefined;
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
export function createFill(o: Opts = {}): Plugin {
  const [toks, req, ag] = [o.producerTokens ?? [], o.requiredProducerTokens ?? [], o.agentToken];
  const requires: ServiceToken<unknown>[] = [operations, operationRegistry, ...req];
  if (o.sourceRoot) requires.push(gitSource);
  const optional: ServiceToken<unknown>[] = [...toks];
  if (ag) optional.push(ag, AGENT_AI);
  return {
    manifest: { version: "0.1.0", id: "platform.fill", requires, optional, provides: [fill] },
    setup(ctx) {
      const [ops, reg] = [ctx.get(operations), ctx.get(operationRegistry)];
      if (!ops || !reg) throw new Error("Missing operations");
      const [ac, ai] = [new AbortController(), ag ? ctx.get(AGENT_AI) : undefined];
      const now = o.now ?? (() => new Date().toISOString());
      const producers = collectProducers(o, ctx);
      const resolveSource = sourceResolver(o, ctx);
      const [lang, readTools] = [o.resolveContentLanguage, o.readTools ?? []];
      const svc = createFillService({
        ops,
        producers,
        lifecycle: ac.signal,
        now,
        ai,
        readTools,
        lang,
        resolveSource,
        producerEnabled: o.producerEnabled,
      });
      const off = reg.register(buildFillProvider(svc, o.sourceRoot), { owner: "fill", prefix: "fill" });
      ctx.effect(() => () => {
        ac.abort(new Error("Fill plugin stopped"));
        off();
      });
      ctx.provide(fill, svc);
    },
  };
}
