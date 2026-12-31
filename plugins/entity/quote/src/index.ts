import { defineEntity } from "@madarch/entity-runtime";
import type { Plugin } from "@madarch/plugin-api";
import { quoteCreateInput } from "./quote.operation-schemas.ts";
import { schema } from "./schema.ts";

const base = defineEntity({
  ...schema,
  batching: false,
  universalWrites: ["create", "relation.link", "relation.unlink", "confirm"],
});
export const entityQuote = base.token;
type QuoteOperation = NonNullable<typeof entityQuote.type>["operations"][number];
function quoteOperations(op: QuoteOperation): QuoteOperation[] {
  if (op.mode === "read") return [op];
  if (op.name !== "quote.create") return [];
  return [
    {
      ...op,
      inputSchema: quoteCreateInput,
      handler: (raw, context) => {
        const audit = context.audit;
        if (audit?.actor.kind !== "agent" || (audit.via !== "cli" && audit.via !== "mcp")) throw new Error("Forbidden");
        const { requestId, text, author, context: quoteContext } = raw as Record<string, unknown>;
        return op.handler(
          { requestId, text, author, context: quoteContext, captureVia: audit.via, reportedBy: audit.actor.id },
          context,
        );
      },
    },
  ];
}
export function createEntityQuote(options: Parameters<typeof base.create>[0]): Plugin {
  const plugin = base.create(options);
  return {
    ...plugin,
    setup: (ctx) =>
      plugin.setup({
        ...ctx,
        provide: (_token, value) => {
          const provider = value as NonNullable<typeof entityQuote.type>;
          return ctx.provide(entityQuote, { ...provider, operations: provider.operations.flatMap(quoteOperations) });
        },
      }),
  };
}
