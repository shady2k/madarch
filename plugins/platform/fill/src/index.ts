import { fill, type FillProducer } from "@madarch/contract-fill";
import { graph } from "@madarch/contract-graph";
import type { OperationProvider } from "@madarch/contract-operations";
import type { Plugin, ServiceToken } from "@madarch/plugin-api";
import { buildFillProvider } from "./operations.ts";
import { createFillService } from "./orchestrator.ts";

export const fillOperations: ServiceToken<OperationProvider> = { name: "fill.operations.v1" };

interface FillOptions {
  readonly producerTokens?: readonly ServiceToken<FillProducer>[];
  readonly producers?: readonly FillProducer[];
  readonly chunkSize?: number;
  readonly now?: () => string;
}

export function createFill(options: FillOptions = {}): Plugin {
  const tokens = options.producerTokens ?? [];
  const staticProducers = options.producers ?? [];
  const chunkSize = options.chunkSize ?? 200;
  const now = options.now ?? (() => new Date().toISOString());
  return {
    manifest: {
      id: "platform.fill",
      requires: [graph.name],
      optional: tokens.map((token) => token.name),
      provides: [fill.name, fillOperations.name],
    },
    setup(ctx) {
      const backend = ctx.get(graph);
      if (!backend) throw new Error("Missing graph.v1");
      const lifecycle = new AbortController();
      ctx.effect(() => () => {
        lifecycle.abort(new Error("Fill plugin stopped"));
      });
      const resolved = tokens.flatMap((token) => {
        const producer = ctx.get(token);
        return producer ? [producer] : [];
      });
      const service = createFillService({
        graph: backend,
        producers: [...resolved, ...staticProducers],
        lifecycle: lifecycle.signal,
        now,
        chunkSize,
      });
      ctx.provide(fill, service);
      ctx.provide(fillOperations, buildFillProvider(service));
    },
  };
}
