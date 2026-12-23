import type { Plugin } from "@madarch/plugin-api";
import { defineEntity } from "@madarch/entity-runtime";
import { createEnsureDefaultsOp } from "./defaults.ts";
import { createQueryRowsOp } from "./rows.ts";
import { schema } from "./schema.ts";

const base = defineEntity(schema);
export const entityQuery = base.token;
type Options = Parameters<typeof base.create>[0];

export function createEntityQuery(options: Options): Plugin {
  const plugin = base.create(options);
  const now = options.now ?? (() => new Date().toISOString());
  return {
    ...plugin,
    setup: (ctx) =>
      plugin.setup({
        ...ctx,
        provide: (_token, value) => {
          const provider = value as NonNullable<typeof entityQuery.type>;
          const operations = Object.freeze([
            ...provider.operations,
            createQueryRowsOp(ctx, options.resolveScope),
            createEnsureDefaultsOp(ctx, options.resolveScope, now),
          ]);
          return ctx.provide(entityQuery, Object.freeze({ ...provider, operations }));
        },
      }),
  };
}
