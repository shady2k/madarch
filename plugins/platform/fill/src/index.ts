import { fill, type FillProducer } from "@madarch/contract-fill";
import { operationRegistry, operations } from "@madarch/contract-operations";
import type { Plugin, ServiceToken } from "@madarch/plugin-api";
import { buildFillProvider } from "./operations.ts";
import { createFillService } from "./orchestrator.ts";
type Opts = {
  requiredProducerTokens?: readonly ServiceToken<FillProducer>[];
  producerTokens?: readonly ServiceToken<FillProducer>[];
  producers?: readonly FillProducer[];
  now?: () => string;
};
export function createFill(opts: Opts = {}): Plugin {
  const [tokens, extras] = [opts.producerTokens ?? [], opts.producers ?? []];
  const required = opts.requiredProducerTokens ?? [];
  const now = opts.now ?? (() => new Date().toISOString());
  const manifest = {
    id: "platform.fill",
    requires: [operations.name, operationRegistry.name, ...required.map((t) => t.name)],
    optional: tokens.map((t) => t.name),
    provides: [fill.name],
  };
  return {
    manifest,
    setup(ctx) {
      const [ops, reg] = [ctx.get(operations), ctx.get(operationRegistry)];
      if (!ops || !reg) throw new Error("Missing operations.v1");
      const ac = new AbortController();
      const ps = [...[...tokens, ...required].flatMap((t) => ctx.get(t) ?? []), ...extras];
      const svc = createFillService({ ops, producers: ps, lifecycle: ac.signal, now });
      const off = reg.register(buildFillProvider(svc), { owner: "fill", prefix: "fill" });
      ctx.effect(() => () => {
        ac.abort(new Error("Fill plugin stopped"));
        off();
      });
      ctx.provide(fill, svc);
    },
  };
}
