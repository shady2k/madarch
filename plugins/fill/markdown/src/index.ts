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
  const produces = Object.freeze(kinds.document ? [kinds.document, kinds.adr, kinds.term] : [kinds.adr, kinds.term]);
  const reads = kinds.repository && kinds.file ? Object.freeze([kinds.repository, kinds.file]) : undefined;
  const producer: FillProducer = {
    id: "markdown",
    name: "Markdown, ADR & Glossary Extractor",
    capabilities: Object.freeze(["snapshot"]),
    coverage: "full",
    produces,
    ...(reads ? { reads } : {}),
    run(input, ctx) {
      ctx.signal.throwIfAborted();
      const repo = readMarkdownRepo(ctx.snapshot, ctx.signal);
      const now = input.verifiedAt ?? ctx.now();
      return Promise.resolve(buildMarkdownBatch(repo, kinds, input.validFrom ?? now, now, ctx.availableKinds));
    },
  };
  Object.freeze(producer);
  return {
    manifest: { version: "0.1.0", id: "fill.markdown", requires: [], provides: [fillMarkdown] },
    setup(ctx) {
      ctx.provide(fillMarkdown, producer);
    },
  };
}
