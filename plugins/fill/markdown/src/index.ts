import type { FillProducer } from "@madarch/contract-fill";
import type { Plugin, ServiceToken } from "@madarch/plugin-api";
import { buildMarkdownBatch, type MarkdownKinds } from "./builder.ts";
import { readMarkdownRepo } from "./files.ts";

export const fillMarkdown: ServiceToken<FillProducer> = { name: "fill.producer.markdown", version: "1.0.0" };

interface FillMarkdownOptions {
  readonly kinds: MarkdownKinds;
}

export function createFillMarkdown(options: FillMarkdownOptions): Plugin {
  const kinds = Object.freeze({ ...options.kinds });
  const producer: FillProducer = {
    id: "markdown",
    name: "Markdown, ADR & Glossary Extractor",
    mode: "deterministic",
    coverage: "full",
    produces: Object.freeze([kinds.document, kinds.adr, kinds.term]),
    run(input, ctx) {
      ctx.signal.throwIfAborted();
      const repo = readMarkdownRepo(input.source, ctx.signal);
      const now = input.verifiedAt ?? ctx.now();
      return Promise.resolve(buildMarkdownBatch(repo, kinds, input.validFrom ?? now, now));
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
