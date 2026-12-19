import type { Plugin } from "@madarch/plugin-api";
import { graph } from "@madarch/contract-graph";
import type { Change, Query, Scope } from "@madarch/contract-graph";
import { operations } from "@madarch/contract-operations";
import type { Operations } from "@madarch/contract-operations";

type Access = { scope: Scope; permissions: readonly string[]; signal: AbortSignal };
type Provider = () => Access;
type Input = Record<string, unknown>;
const names = ["graph.read", "graph.apply"] as const;
const object = (value: unknown): Input => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid input");
  return value as Input;
};
function current(provider: Provider, name: string): Access {
  const access = provider();
  access.signal.throwIfAborted();
  if (!access.permissions.includes(name) || !access.scope.graphId || !access.scope.subject)
    throw new Error("Forbidden");
  return access;
}
function visible(provider: Provider, name: string): boolean {
  try {
    current(provider, name);
    return true;
  } catch {
    return false;
  }
}
function query(input: Input): Query {
  if (input.cursor !== undefined && typeof input.cursor !== "string") throw new Error("Invalid cursor");
  if (input.limit !== undefined && (!Number.isInteger(input.limit) || Number(input.limit) <= 0))
    throw new Error("Invalid limit");
  return {
    ...(typeof input.cursor === "string" ? { cursor: input.cursor } : {}),
    ...(typeof input.limit === "number" ? { limit: input.limit } : {}),
  };
}
function same(a: Access, b: Access): boolean {
  return (
    a.scope.graphId === b.scope.graphId && a.scope.subject === b.scope.subject && a.scope.revision === b.scope.revision
  );
}
export function createOperations(provider: Provider): Plugin {
  return {
    manifest: { id: "operations", requires: [graph.name], provides: [operations.name] },
    setup(ctx) {
      const backend = ctx.get(graph);
      if (!backend) throw new Error("Missing graph.v1");
      const cursors = new Map<string, { cursor: string; scope: Scope }>();
      const api: Operations = {
        list: () => names.filter((name) => visible(provider, name)),
        describe: (name) =>
          names.includes(name as (typeof names)[number]) && visible(provider, name) ? name : undefined,
        async invoke(name, value, signal) {
          if (!names.includes(name as (typeof names)[number])) throw new Error("Unknown operation");
          const access = current(provider, name);
          const combined = AbortSignal.any([access.signal, ...(signal ? [signal] : [])]);
          combined.throwIfAborted();
          const input = object(value);
          if (name === "graph.apply") {
            if (typeof input.requestId !== "string" || !Array.isArray(input.changes))
              throw new Error("Invalid changes");
            await backend.apply(access.scope, input.requestId, input.changes as Change[], combined);
            combined.throwIfAborted();
            if (!same(access, current(provider, name))) throw new Error("Forbidden");
            return;
          }
          let q = query(input);
          if (q.cursor) {
            const saved = cursors.get(q.cursor);
            if (!saved || !same(access, { ...access, scope: saved.scope })) throw new Error("Invalid cursor");
            q = { ...q, cursor: saved.cursor };
          }
          const page = await backend.read(access.scope, q, combined);
          combined.throwIfAborted();
          if (!same(access, current(provider, name))) throw new Error("Forbidden");
          if (!page.cursor) return page;
          const cursor = crypto.randomUUID();
          cursors.set(cursor, { cursor: page.cursor, scope: { ...access.scope } });
          return { ...page, cursor };
        },
      };
      ctx.provide(operations, api);
    },
  };
}
