import type { Plugin } from "@madarch/plugin-api";
import { defineEntity } from "@madarch/entity-runtime";
import { createSavedViewOps } from "./view-ops.ts";
import { schema } from "./schema.ts";

const base = defineEntity(schema);
export const entitySavedView = base.token;
type Options = Parameters<typeof base.create>[0];

export function createEntitySavedView(options: Options): Plugin {
  const plugin = base.create(options);
  const now = options.now ?? (() => new Date().toISOString());
  return {
    ...plugin,
    setup: (ctx) =>
      plugin.setup({
        ...ctx,
        provide: (_token, value) => {
          const provider = value as NonNullable<typeof entitySavedView.type>;
          const operations = Object.freeze([
            ...provider.operations,
            ...createSavedViewOps(ctx, options.resolveScope, now),
          ]);
          return ctx.provide(entitySavedView, Object.freeze({ ...provider, operations }));
        },
      }),
  };
}
