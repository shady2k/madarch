import type { Plugin } from "@madarch/plugin-api";
import { defineEntity } from "@madarch/entity-runtime";
import { createCollectionRowsOp } from "./rows.ts";
import { schema } from "./schema.ts";

const base = defineEntity(schema);
export const entityCollection = base.token;
type Options = Parameters<typeof base.create>[0];

export function createEntityCollection(options: Options): Plugin {
  const plugin = base.create(options);
  return {
    ...plugin,
    setup: (ctx) =>
      plugin.setup({
        ...ctx,
        provide: (_token, value) => {
          const provider = value as NonNullable<typeof entityCollection.type>;
          const operations = Object.freeze([...provider.operations, createCollectionRowsOp(ctx, options.resolveScope)]);
          return ctx.provide(entityCollection, Object.freeze({ ...provider, operations }));
        },
      }),
  };
}
