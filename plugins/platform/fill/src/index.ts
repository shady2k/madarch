import { aiFor } from "@madarch/contract-ai";
import { fill, type FillAgentProducer, type FillProducer } from "@madarch/contract-fill";
import { operationRegistry, operations } from "@madarch/contract-operations";
import type { Plugin, ServiceToken } from "@madarch/plugin-api";
import { buildFillProvider } from "./operations.ts";
import { createFillService } from "./orchestrator.ts";
import type { AnyProducer } from "./plan.ts";

const FILL_AGENT_AI = aiFor("fill.agent");

type Opts = {
  requiredProducerTokens?: readonly ServiceToken<FillProducer>[];
  producerTokens?: readonly ServiceToken<FillProducer>[];
  agentToken?: ServiceToken<FillAgentProducer>;
  producers?: readonly AnyProducer[];
  now?: () => string;
};

export function createFill(opts: Opts = {}): Plugin {
  const {
    producerTokens: tokens = [],
    producers: extras = [],
    requiredProducerTokens: required = [],
    agentToken,
  } = opts;
  const now = opts.now ?? (() => new Date().toISOString());
  const optional = [...tokens.map((t) => t.name), ...(agentToken ? [agentToken.name, FILL_AGENT_AI.name] : [])];
  const manifest = {
    id: "platform.fill",
    requires: [operations.name, operationRegistry.name, ...required.map((t) => t.name)],
    optional,
    provides: [fill.name],
  };
  return {
    manifest,
    setup(ctx) {
      const [ops, reg] = [ctx.get(operations), ctx.get(operationRegistry)];
      if (!ops || !reg) throw new Error("Missing operations");
      const ai = agentToken ? ctx.get(FILL_AGENT_AI) : undefined;
      const agent = agentToken ? ctx.get(agentToken) : undefined;
      const ac = new AbortController();
      const ps: AnyProducer[] = [
        ...[...tokens, ...required].flatMap((t) => ctx.get(t) ?? []),
        ...(agent ? [agent] : []),
        ...extras,
      ];
      const svc = createFillService({ ops, ...(ai ? { ai } : {}), producers: ps, lifecycle: ac.signal, now });
      const off = reg.register(buildFillProvider(svc), { owner: "fill", prefix: "fill" });
      ctx.effect(() => () => {
        ac.abort(new Error("Fill plugin stopped"));
        off();
      });
      ctx.provide(fill, svc);
    },
  };
}
