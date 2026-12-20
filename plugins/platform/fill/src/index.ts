import { aiFor } from "@madarch/contract-ai";
import { fill, type FillAgentProducer, type FillProducer } from "@madarch/contract-fill";
import { operationRegistry, operations } from "@madarch/contract-operations";
import type { Plugin, ServiceToken } from "@madarch/plugin-api";
import { buildFillProvider } from "./operations.ts";
import { createFillService } from "./orchestrator.ts";
import type { AnyProducer } from "./plan.ts";

const AGENT_AI = aiFor("fill.agent");
type Opts = {
  requiredProducerTokens?: readonly ServiceToken<FillProducer>[];
  producerTokens?: readonly ServiceToken<FillProducer>[];
  agentToken?: ServiceToken<FillAgentProducer>;
  producers?: readonly AnyProducer[];
  now?: () => string;
  resolveContentLanguage?: (workspaceId: string) => string | undefined;
};
export function createFill(o: Opts = {}): Plugin {
  const [toks, req, extras, ag] = [o.producerTokens ?? [], o.requiredProducerTokens ?? [], o.producers ?? [], o.agentToken];
  const optional = [...toks.map((t) => t.name), ...(ag ? [ag.name, AGENT_AI.name] : [])];
  const requires = [operations.name, operationRegistry.name, ...req.map((t) => t.name)];
  return {
    manifest: { id: "platform.fill", requires, optional, provides: [fill.name] },
    setup(ctx) {
      const [ops, reg] = [ctx.get(operations), ctx.get(operationRegistry)];
      if (!ops || !reg) throw new Error("Missing operations");
      const ac = new AbortController();
      const agent = ag ? ctx.get(ag) : undefined;
      const ai = ag ? ctx.get(AGENT_AI) : undefined;
      const producers: AnyProducer[] = [...[...toks, ...req].flatMap((t) => ctx.get(t) ?? []), ...(agent ? [agent] : []), ...extras];
      const rt = { ops, producers, lifecycle: ac.signal, now: o.now ?? (() => new Date().toISOString()) };
      const svc = createFillService({
        ...rt,
        ...(ai ? { ai } : {}),
        ...(o.resolveContentLanguage ? { resolveContentLanguage: o.resolveContentLanguage } : {}),
      });
      const off = reg.register(buildFillProvider(svc), { owner: "fill", prefix: "fill" });
      ctx.effect(() => () => {
        ac.abort(new Error("Fill plugin stopped"));
        off();
      });
      ctx.provide(fill, svc);
    },
  };
}
