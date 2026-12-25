import type { Plugin } from "@madarch/plugin-api";
import { defineEntity } from "@madarch/entity-runtime";
import { createBlockListByOwnerOp } from "./list-by-owner.ts";
import { createBlockPlacementOps } from "./placement.ts";
import { schema } from "./schema.ts";

const base = defineEntity({ ...schema, batching: false });
export const entityBlock = base.token;
type Options = Parameters<typeof base.create>[0];
const REPLACED = new Set(["block.relation.link", "block.relation.unlink"]);

export function createEntityBlock(options: Options): Plugin {
  const plugin = base.create(options);
  return {
    ...plugin,
    setup: (ctx) =>
      plugin.setup({
        ...ctx,
        provide: (_token, value) => {
          const provider = value as NonNullable<typeof entityBlock.type>;
          const kept = provider.operations.filter((op) => !REPLACED.has(op.name));
          const operations = Object.freeze([
            ...kept,
            ...createBlockPlacementOps(ctx, options.resolveScope),
            createBlockListByOwnerOp(ctx, options.resolveScope),
          ]);
          return ctx.provide(entityBlock, Object.freeze({ ...provider, operations }));
        },
      }),
  };
}
