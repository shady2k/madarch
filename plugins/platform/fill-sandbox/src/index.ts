import { sourcePathForConsumer } from "@madarch/contract-source";
import type { FillBatch, FillProducer, FillProducerContext } from "@madarch/contract-fill";
import type { Plugin, ServiceToken } from "@madarch/plugin-api";
import { runSandbox, type FillSandbox } from "./sandbox.ts";
export type { FillSandbox } from "./sandbox.ts";
type Extractor = {
  readonly id: string;
  readonly name: string;
  readonly produces: readonly string[];
  readonly reads?: readonly string[];
};
export function isolatedProducer(entry: Extractor, sandbox?: FillSandbox) {
  const token: ServiceToken<FillProducer> = { name: `fill.producer.${entry.id}`, version: "1.0.0" };
  const pluginId = `fill.${entry.id}`;
  const producer: FillProducer = {
    ...entry,
    mode: "deterministic",
    coverage: "full",
    async run(input, ctx) {
      if (!ctx.snapshot?.commitSha) throw new Error("Isolated fill requires a committed Git snapshot");
      const result = (await runSandbox(
        sandbox,
        {
          id: entry.id,
          input: { ...input, source: { kind: "git-repo", path: "" } },
          snapshot: {
            ...ctx.snapshot,
            files: ctx.snapshot.files.filter((file) => sourcePathForConsumer(file.path, entry.id)),
          },
          now: ctx.now(),
        },
        ctx.signal,
      )) as FillBatch;
      if (
        result.producerId !== entry.id ||
        result.commitSha !== ctx.snapshot.commitSha ||
        !Array.isArray(result.intents)
      )
        throw new Error("Invalid isolated fill batch");
      return result;
    },
  };
  const plugin: Plugin = {
    manifest: { id: pluginId, requires: [], provides: [token.name] },
    setup(ctx) {
      ctx.provide(token, producer);
    },
  };
  return { token, plugin, pluginId };
}

export function fillWorkerContext(
  snapshot: NonNullable<FillProducerContext["snapshot"]>,
  now: string,
): FillProducerContext {
  return { signal: new AbortController().signal, now: () => now, snapshot };
}
