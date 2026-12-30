import type { FillProducer } from "@madarch/contract-fill";
import type { Plugin, ServiceToken } from "@madarch/plugin-api";
import {
  buildMarkdownBatch,
  type MarkdownAdrRules,
  type MarkdownDocKindRules,
  type MarkdownKinds,
  type MarkdownRelations,
} from "./builder.ts";
import { readMarkdownRepo } from "./files.ts";

export const fillMarkdown: ServiceToken<FillProducer> = { name: "fill.producer.markdown", version: "1.0.0" };

interface FillMarkdownOptions {
  readonly kinds: MarkdownKinds;
  readonly relations: MarkdownRelations;
  readonly adrRules?: MarkdownAdrRules;
  readonly docKindRules?: MarkdownDocKindRules;
}

export function createFillMarkdown(options: FillMarkdownOptions): Plugin {
  const kinds = Object.freeze({ ...options.kinds });
  const relations = Object.freeze({ ...options.relations });
  const produces = Object.freeze(kinds.document ? [kinds.document, kinds.adr] : [kinds.adr]);
  const reads = kinds.repository && kinds.file ? Object.freeze([kinds.repository, kinds.file]) : undefined;
  const producer: FillProducer = {
    id: "markdown",
    name: "Markdown & ADR Extractor",
    locales: {
      en: { title: "Markdown & ADR Extractor" },
      ru: { title: "Извлечение данных из Markdown и архитектурных решений" },
    },
    capabilities: Object.freeze(["snapshot"]),
    coverage: "full",
    produces,
    ...(reads ? { reads } : {}),
    run(input, ctx) {
      ctx.signal.throwIfAborted();
      const repo = readMarkdownRepo(ctx.snapshot, ctx.signal);
      const now = input.verifiedAt ?? ctx.now();
      return Promise.resolve(
        buildMarkdownBatch(repo, kinds, relations, input.validFrom ?? now, now, ctx.availableKinds, {
          adrRules: options.adrRules,
          docKindRules: options.docKindRules,
        }),
      );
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
