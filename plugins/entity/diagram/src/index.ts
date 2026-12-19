import { graph, type Scope } from "@madarch/contract-graph";
import type { OperationContext, OperationProvider } from "@madarch/contract-operations";
import type { Plugin, ServiceToken } from "@madarch/plugin-api";
import { buildProvider } from "./ops.ts";
import { DIAGRAM_TYPE_RULE, type DiagramEntity } from "./spec.ts";
import type { EntityRuntime } from "./store.ts";

export { DIAGRAM_TYPE_RULE };
export type { DiagramEntity };

export const entityDiagram: ServiceToken<OperationProvider> = { name: "entity.diagram.v1" };

interface EntityPluginOptions {
  readonly resolveScope: (context: OperationContext) => Scope;
  readonly maxPages?: number;
  readonly pageSize?: number;
  readonly now?: () => string;
}

export function createEntityDiagram(options: EntityPluginOptions): Plugin {
  const maxPages = options.maxPages ?? 200;
  const pageSize = options.pageSize ?? 200;
  if (!Number.isInteger(maxPages) || maxPages <= 0) throw new Error("Invalid maxPages");
  if (!Number.isInteger(pageSize) || pageSize <= 0) throw new Error("Invalid pageSize");
  const now = options.now ?? (() => new Date().toISOString());
  return {
    manifest: { id: "system.entity.diagram", requires: [graph.name], provides: [entityDiagram.name] },
    setup(ctx) {
      const backend = ctx.get(graph);
      if (!backend) throw new Error("Missing graph.v1");
      const lifecycle = new AbortController();
      let stopped = false;
      ctx.effect(() => () => {
        stopped = true;
        lifecycle.abort(new Error("Entity diagram plugin stopped"));
      });
      const rt: EntityRuntime = {
        backend,
        resolveScope: options.resolveScope,
        lifecycle: lifecycle.signal,
        assertActive: () => {
          if (stopped) throw new Error("Entity diagram plugin stopped");
        },
        maxPages,
        pageSize,
        now,
      };
      ctx.provide(entityDiagram, buildProvider(rt));
    },
  };
}
