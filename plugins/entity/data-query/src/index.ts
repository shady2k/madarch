import type { OperationSpec } from "@madarch/contract-operations";
import type { Plugin } from "@madarch/plugin-api";
import { defineEntity, entityId, readRowSetText as nonEmpty } from "@madarch/entity-runtime";
import { createEnsureDefaultsOp, isDefaultQuery } from "./defaults.ts";
import { z } from "zod";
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

const createTitleInput = z.object({
  slug: z.string().optional(),
  sourceOperation: z.string().optional(),
});

async function defaultTitleSourceForCreate(
  baseInput: Record<string, unknown>,
  context: Parameters<OperationSpec["handler"]>[1],
): Promise<string | undefined> {
  const decoded = createTitleInput.safeParse(baseInput);
  if (!decoded.success) return undefined;
  const slug = nonEmpty(decoded.data.slug);
  const sourceOp = decoded.data.sourceOperation;
  const source = sourceOp ? context.describeWorkspaceReads?.().find((desc) => desc.name === sourceOp) : undefined;
  if (!slug || !source) return undefined;
  const id = await entityId(schema.prefix, [slug, null]);
  return (await isDefaultQuery(slug, id, source)) ? source.name : undefined;
}

function withDefaultTitleOnCreate(op: OperationSpec): OperationSpec {
  return {
    ...op,
    async handler(raw, context) {
      if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return op.handler(raw, context);
      const baseInput = Object.fromEntries(Object.entries(raw).filter(([key]) => key !== "titleSourceOperation"));
      const titleSourceOperation = await defaultTitleSourceForCreate(baseInput, context);
      return op.handler(titleSourceOperation ? { ...baseInput, titleSourceOperation } : baseInput, context);
    },
  };
}

export function createEntityQuery(options: Options): Plugin {
  const now = options.now ?? (() => new Date().toISOString());
  return base.create(options, (ctx, operations) => [
    ...operations.map((op) =>
      op.recordAction === "get"
        ? withDefaultTitle(op)
        : op.recordAction === "create"
          ? withDefaultTitleOnCreate(op)
          : op,
    ),
    createQueryRowsOp(ctx, options.resolveScope),
    createEnsureDefaultsOp(ctx, options.resolveScope, now),
  ]);
}
