import { graph, type Scope } from "@madarch/contract-graph";
import type { OperationContext, OperationProvider } from "@madarch/contract-operations";
import type { Plugin, ServiceToken } from "@madarch/plugin-api";
import { buildProvider } from "./ops.ts";
import { COMPONENT_TYPE_RULE } from "./spec.ts";
export { COMPONENT_TYPE_RULE };
export const dependsOnRelation = "depends_on" satisfies (typeof COMPONENT_TYPE_RULE.relations.out)[number];
import type { EntityRuntime } from "./store.ts";
export const entityComponent: ServiceToken<OperationProvider> = { name: "entity.component", version: "1.0.0" };
interface EntityPluginOptions {
  readonly resolveScope: (context: OperationContext) => Scope;
  readonly maxPages?: number;
  readonly pageSize?: number;
  readonly now?: () => string;
}
export function createEntityComponent(options: EntityPluginOptions): Plugin {
  const maxPages = options.maxPages ?? 200;
  const pageSize = options.pageSize ?? 200;
  if (!Number.isInteger(maxPages) || maxPages <= 0) throw new Error("Invalid maxPages");
  if (!Number.isInteger(pageSize) || pageSize <= 0) throw new Error("Invalid pageSize");
  const now = options.now ?? (() => new Date().toISOString());
  return {
    manifest: {
      version: "0.1.0",
      id: "system.entity.component",
      requires: [graph],
      provides: [{ ...entityComponent, extensions: [{ slot: "entity", id: COMPONENT_TYPE_RULE.kind }] }],
    },
    setup(ctx) {
      const backend = ctx.get(graph);
      if (!backend) throw new Error("Missing graph");
      const lifecycle = new AbortController();
      let stopped = false;
      ctx.effect(() => () => {
        stopped = true;
        lifecycle.abort(new Error("Entity component plugin stopped"));
      });
      const rt: EntityRuntime = {
        backend,
        resolveScope: options.resolveScope,
        lifecycle: lifecycle.signal,
        assertActive: () => {
          if (stopped) throw new Error("Entity component plugin stopped");
        },
        maxPages,
        pageSize,
        now,
      };
      ctx.provide(entityComponent, buildProvider(rt));
    },
  };
}
