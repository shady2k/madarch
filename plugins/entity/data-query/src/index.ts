import type { OperationSpec } from "@madarch/contract-operations";
import type { Plugin } from "@madarch/plugin-api";
import { defineEntity } from "@madarch/entity-runtime";
import { createEnsureDefaultsOp, isDefaultQuery } from "./defaults.ts";
import { isRec, nonEmpty } from "./eval.ts";
import { createQueryRowsOp } from "./rows.ts";
import { schema } from "./schema.ts";

const base = defineEntity(schema);
export const entityQuery = base.token;
type Options = Parameters<typeof base.create>[0];

function withDefaultTitle(op: OperationSpec): OperationSpec {
  return {
    ...op,
    async handler(raw, context) {
      const result = await op.handler(raw, context);
      if (!isRec(result) || !isRec(result["entity"])) return result;
      const entity = result["entity"];
      const source = context.describeWorkspaceReads?.().find((desc) => desc.name === entity["sourceOperation"]);
      return source &&
        (await isDefaultQuery(
          nonEmpty(entity["slug"]),
          typeof entity["id"] === "string" ? entity["id"] : undefined,
          source,
        ))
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
