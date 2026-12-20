import { gitSource, type SourceSnapshot } from "@madarch/contract-source";
import { fill, type FillSource, type FillProducer } from "@madarch/contract-fill";
import { operationRegistry, operations } from "@madarch/contract-operations";
import type { Plugin, ServiceToken } from "@madarch/plugin-api";
import { buildFillProvider } from "./operations.ts";
import { createFillService } from "./orchestrator.ts";
type Opts = {
  sourceRoot?: string;
  resolveSource?: (source: FillSource, signal: AbortSignal, consumers: readonly string[]) => Promise<SourceSnapshot>;
  requiredProducerTokens?: readonly ServiceToken<FillProducer>[];
  producerTokens?: readonly ServiceToken<FillProducer>[];
  producers?: readonly FillProducer[];
  now?: () => string;
};
export function createFill(opts: Opts = {}): Plugin {
  const { producerTokens: tokens = [], producers: extras = [], requiredProducerTokens: required = [] } = opts;
  const now = opts.now ?? (() => new Date().toISOString());
  const requires = [operations, operationRegistry, ...required, ...(opts.sourceRoot ? [gitSource] : [])];
  const manifest = {
    id: "platform.fill",
    requires: requires.map((token) => token.name),
    optional: tokens.map((t) => t.name),
    provides: [fill.name],
  };
  return {
    manifest,
    setup(ctx) {
      const [ops, reg] = [ctx.get(operations), ctx.get(operationRegistry)];
      if (!ops || !reg) throw new Error("Missing operations");
      const ac = new AbortController();
      const ps = [...[...tokens, ...required].flatMap((t) => ctx.get(t) ?? []), ...extras];
      const git = opts.sourceRoot ? ctx.get(gitSource) : undefined;
      if (opts.sourceRoot && !git) throw new Error("Missing fill source providers");
      const resolveSource: Opts["resolveSource"] = git
        ? (source, signal, consumers) => git.snapshot({ ...source, consumers }, signal)
        : opts.resolveSource;
      const svc = createFillService({ ops, producers: ps, lifecycle: ac.signal, now, resolveSource });
      const off = reg.register(buildFillProvider(svc, opts.sourceRoot), { owner: "fill", prefix: "fill" });
      ctx.effect(() => () => {
        ac.abort(new Error("Fill plugin stopped"));
        off();
      });
      ctx.provide(fill, svc);
    },
  };
}
