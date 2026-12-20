import { aiFor } from "@madarch/contract-ai";
import { fill, type FillAgentProducer, type FillProducer, type FillSource } from "@madarch/contract-fill";
import { operationRegistry, operations } from "@madarch/contract-operations";
import { gitSource, type SourceSnapshot } from "@madarch/contract-source";
import type { Plugin, ServiceToken } from "@madarch/plugin-api";
import { buildFillProvider } from "./operations.ts";
import { createFillService } from "./orchestrator.ts";
import type { AnyProducer } from "./plan.ts";
const AGENT_AI = aiFor("fill.agent");
type Opts = {
  sourceRoot?: string;
  resolveSource?: (source: FillSource, signal: AbortSignal, consumers: readonly string[]) => Promise<SourceSnapshot>;
  requiredProducerTokens?: readonly ServiceToken<FillProducer>[];
  producerTokens?: readonly ServiceToken<FillProducer>[];
  agentToken?: ServiceToken<FillAgentProducer>;
  producers?: readonly AnyProducer[];
  now?: () => string;
  resolveContentLanguage?: (ws: string) => string | undefined;
};
export function createFill(o: Opts = {}): Plugin {
  const [toks, req, ag] = [o.producerTokens ?? [], o.requiredProducerTokens ?? [], o.agentToken];
  return {
    manifest: {
      id: "platform.fill",
      requires: [operations.name, operationRegistry.name, ...req.map((t) => t.name), ...(o.sourceRoot ? [gitSource.name] : [])],
      optional: [...toks.map((t) => t.name), ...(ag ? [ag.name, AGENT_AI.name] : [])],
      provides: [fill.name],
    },
    setup(ctx) {
      const [ops, reg] = [ctx.get(operations), ctx.get(operationRegistry)];
      if (!ops || !reg) throw new Error("Missing operations");
      const [ac, agent, ai] = [new AbortController(), ag ? ctx.get(ag) : undefined, ag ? ctx.get(AGENT_AI) : undefined];
      const git = o.sourceRoot ? ctx.get(gitSource) : undefined;
      if (o.sourceRoot && !git) throw new Error("Missing fill source providers");
      const resolveSource: Opts["resolveSource"] = git
        ? (source, signal, consumers) => git.snapshot({ ...source, consumers }, signal)
        : o.resolveSource;
      const producers: AnyProducer[] = [
        ...[...toks, ...req].flatMap((t) => ctx.get(t) ?? []),
        ...(agent ? [agent] : []),
        ...(o.producers ?? []),
      ];
      const now = o.now ?? (() => new Date().toISOString());
      const svc = createFillService({
        ops,
        producers,
        lifecycle: ac.signal,
        now,
        ai,
        lang: o.resolveContentLanguage,
        resolveSource,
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
