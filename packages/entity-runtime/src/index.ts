import { graph, type Scope } from "@madarch/contract-graph";
import type { OperationContext, OperationProvider } from "@madarch/contract-operations";
import type { Plugin, ServiceToken } from "@madarch/plugin-api";
import { operationsFor, type EntityQuery } from "./operations.ts";
import { validateSchema, type EntitySchema } from "./schema.ts";
export { entityId, keyRelation } from "./identity.ts";
export { readSnapshot } from "./graph.ts";
export type { Edge, Node, Snapshot } from "./graph.ts";
interface Options {
  readonly resolveScope: (c: OperationContext) => Scope;
  readonly now?: () => string;
}
export function defineEntity(schema: EntitySchema, queries: Readonly<Record<string, EntityQuery>> = {}) {
  const definition = validateSchema(structuredClone(schema));
  const { prefix } = definition;
  const token: ServiceToken<OperationProvider> = { name: `entity.${prefix}.v1` };
  return {
    token,
    kind: definition.kind,
    create: (options: Options): Plugin => {
      return {
        manifest: { id: `system.entity.${prefix}`, requires: [graph.name], provides: [token.name] },
        setup(ctx) {
          const backend = ctx.get(graph);
          if (!backend) throw new Error("Missing graph.v1");
          const lifetime = new AbortController();
          ctx.effect(() => () => {
            lifetime.abort();
          });
          const rt = {
            graph: backend,
            scope: options.resolveScope,
            signal: lifetime.signal,
            now: options.now ?? (() => new Date().toISOString()),
          };
          const operations = operationsFor(rt, definition, queries);
          ctx.provide(
            token,
            Object.freeze({
              owner: prefix,
              prefix,
              operations: Object.freeze(operations.map((op) => Object.freeze(op))),
            }),
          );
        },
      };
    },
  };
}
