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
export function defineEntity(
  schema: EntitySchema & { readonly deletable?: true },
  queries: Readonly<Record<string, EntityQuery>> = {},
) {
  const { deletable, ...def } = structuredClone(schema);
  const { prefix } = validateSchema(def);
  const extensions = Object.freeze([Object.freeze({ slot: "entity", id: def.kind })]);
  const token: ServiceToken<OperationProvider> = {
    name: `entity.${prefix}`,
    version: "1.0.0",
    describeExtensions: () => extensions,
  };
  const create = (o: Options): Plugin => ({
    manifest: {
      id: `system.entity.${prefix}`,
      requires: [graph.name],
      provides: [{ name: token.name, version: token.version, extensions }],
    },
    setup(ctx) {
      const backend = ctx.get(graph);
      if (!backend) throw new Error("Missing graph");
      const life = new AbortController();
      ctx.effect(() => life.abort.bind(life));
      const rt = {
        graph: backend,
        scope: o.resolveScope,
        signal: life.signal,
        now: o.now ?? (() => new Date().toISOString()),
      };
      const operations = Object.freeze(operationsFor(rt, def, queries, deletable).map(Object.freeze));
      ctx.provide(token, Object.freeze({ owner: prefix, prefix, operations }));
    },
  });
  return { token, kind: def.kind, create };
}
