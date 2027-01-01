import { defineEntity, type EntityOperationSpec } from "@madarch/entity-runtime";
import type { Plugin } from "@madarch/plugin-api";
import { quoteCreateInput, quoteCreatePayload } from "./quote.operation-schemas.ts";
import { schema } from "./schema.ts";

const base = defineEntity({
  ...schema,
  batching: false,
  universalWrites: ["create", "relation.link", "relation.unlink", "confirm"],
});
export const entityQuote = base.token;
function quoteOperations(op: EntityOperationSpec): EntityOperationSpec[] {
  if (op.mode === "read") return [op];
  if (op.recordAction !== "create") return [];
  return [
    {
      ...op,
      inputSchema: quoteCreateInput,
      handler: (raw, context) => {
        const audit = context.audit;
        if (audit?.actor.kind !== "agent" || (audit.via !== "cli" && audit.via !== "mcp")) throw new Error("Forbidden");
        const input = quoteCreatePayload.parse(raw);
        return op.handler({ ...input, captureVia: audit.via, reportedBy: audit.actor.id }, context);
      },
    },
  ];
}
export function createEntityQuote(options: Parameters<typeof base.create>[0]): Plugin {
  return base.create(options, (_ctx, operations) => operations.flatMap(quoteOperations));
}
