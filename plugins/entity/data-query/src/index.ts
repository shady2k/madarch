import type { OperationSpec } from "@madarch/contract-operations";
import type { Plugin } from "@madarch/plugin-api";
import { defineEntity } from "@madarch/entity-runtime";
import { createEnsureDefaultsOp, isDefaultQuery } from "./defaults.ts";
import { z } from "zod";
import { nonEmpty } from "./eval.ts";
import { createQueryRowsOp } from "./rows.ts";
import { schema } from "./schema.ts";

const base = defineEntity(schema);
export const entityQuery = base.token;
type Options = Parameters<typeof base.create>[0];

const titleInput = z.object({
  entity: z.object({ id: z.string().optional(), slug: z.string().optional(), sourceOperation: z.string() }),
});

function withDefaultTitle(op: OperationSpec): OperationSpec {
  return {
    ...op,
    async handler(raw, context) {
      const result = await op.handler(raw, context);
      const decoded = titleInput.safeParse(result);
      if (!decoded.success || typeof result !== "object" || result === null) return result;
      const { entity } = decoded.data;
      const source = context.describeWorkspaceReads?.().find((desc) => desc.name === entity.sourceOperation);
      return source && (await isDefaultQuery(nonEmpty(entity.slug), entity.id, source))
        ? { ...result, titleSourceOperation: source.name }
        : result;
    },
  };
}

export function createEntityQuery(options: Options): Plugin {
  const now = options.now ?? (() => new Date().toISOString());
  return base.create(options, (ctx, operations) => [
    ...operations.map((op) => (op.recordAction === "get" ? withDefaultTitle(op) : op)),
    createQueryRowsOp(ctx, options.resolveScope),
    createEnsureDefaultsOp(ctx, options.resolveScope, now),
  ]);
}
