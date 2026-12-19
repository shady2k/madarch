import type { FillProducer } from "@madarch/contract-fill";
import type { Plugin, ServiceToken } from "@madarch/plugin-api";
import { buildMarkdownBatch } from "./builder.ts";
import { readMarkdownRepo } from "./files.ts";

export const fillMarkdown: ServiceToken<FillProducer> = { name: "fill.producer.markdown.v1" };

export function createFillMarkdown(): Plugin {
  const producer: FillProducer = {
    id: "markdown",
    name: "Markdown, ADR & Glossary Extractor",
    mode: "deterministic",
    coverage: "full",
    produces: Object.freeze(["document", "adr", "glossary-term"]),
    run(input, ctx) {
      ctx.signal.throwIfAborted();
      const repo = readMarkdownRepo(input.source, ctx.signal);
      const now = input.verifiedAt ?? ctx.now();
      return Promise.resolve(buildMarkdownBatch(repo, input.validFrom ?? now, now));
    },
  };
  Object.freeze(producer);
  return {
    manifest: { id: "fill.markdown", requires: [], provides: [fillMarkdown.name] },
    setup(ctx) {
      ctx.provide(fillMarkdown, producer);
    },
  };
}
