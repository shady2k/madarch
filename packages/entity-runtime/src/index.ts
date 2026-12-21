import { graph, type Scope } from "@madarch/contract-graph";
import type { OperationContext, OperationProvider } from "@madarch/contract-operations";
import type { Plugin, ServiceToken } from "@madarch/plugin-api";
import { operationsFor, type EntityQuery } from "./operations.ts";
import { validateSchema, type EntitySchema } from "./schema.ts";
export { entityId, keyRelation } from "./identity.ts";
export { readSnapshot, safeApply, type Edge, type Node, type Snapshot } from "./graph.ts";
export { countActiveRelations, createRelationOps, filterRelations } from "./relation-ops.ts";
interface Options {
  readonly resolveScope: (c: OperationContext) => Scope;
  readonly now?: () => string;
}
export function defineEntity(schema: EntitySchema, queries: Readonly<Record<string, EntityQuery>> = {}) {
  const def = validateSchema(structuredClone(schema));
  const { prefix, kind } = def;
  const token: ServiceToken<OperationProvider> = { name: `entity.${prefix}`, version: "1.0.0" };
  const create = (o: Options): Plugin => ({
    manifest: { id: `system.entity.${prefix}`, requires: [graph.name], provides: [token.name] },
    setup(ctx) {
      const backend = ctx.get(graph);
      if (!backend) throw new Error("Missing graph");
      const life = new AbortController();
      const stop = () => {
        life.abort();
      };
      ctx.effect(() => stop);
      const rt = {
        graph: backend,
        scope: o.resolveScope,
        signal: life.signal,
        now: o.now ?? (() => new Date().toISOString()),
      };
      const operations = Object.freeze(operationsFor(rt, def, queries).map((op) => Object.freeze(op)));
      ctx.provide(token, Object.freeze({ owner: prefix, prefix, operations }));
    },
  });
  return { token, kind, create };
}
