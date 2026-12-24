import { graph, type Graph, type Scope } from "@madarch/contract-graph";
import type { OperationContext, OperationProvider, OperationSpec } from "@madarch/contract-operations";
import { defineEntity } from "@madarch/entity-runtime";
import type { Plugin } from "@madarch/plugin-api";
import { schema } from "./schema.ts";

const ALLOWED_KINDS: Readonly<Record<string, readonly string[]>> = {
  belongsTo: ["user"],
  maintainedBy: ["bot", "service"],
};

const base = defineEntity(schema);
export const { token: entityAccount, kind: accountKind } = base;

function guardAccountLink(
  op: OperationSpec,
  backend: Graph,
  resolveScope: (c: OperationContext) => Scope,
): OperationSpec {
  if (op.name !== "account.relation.link") return op;
  return {
    ...op,
    async handler(input: unknown, ctx: OperationContext) {
      const rec = typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
      const rel = typeof rec["relationType"] === "string" ? rec["relationType"] : "";
      const allowed = Object.hasOwn(ALLOWED_KINDS, rel) ? ALLOWED_KINDS[rel] : undefined;
      if (allowed) {
        const fromId = typeof rec["fromId"] === "string" ? rec["fromId"] : "";
        const res = await backend.read(resolveScope(ctx), { ids: [`node:${fromId}`] }, ctx.signal);
        const items = res.items as ReadonlyArray<{ kind?: string; value?: Record<string, unknown> }>;
        const node = items.find((item) => item.kind === "node" && item.value?.["id"] === fromId)?.value;
        const kind = typeof node?.["kind"] === "string" ? node["kind"] : "";
        if (!allowed.includes(kind)) {
          throw new Error(`Relation ${rel} requires account kind ${allowed.join(" or ")}, got ${kind || "unknown"}`);
        }
      }
      return op.handler(input, ctx);
    },
  };
}

export function createEntityAccount(o: {
  readonly resolveScope: (c: OperationContext) => Scope;
  readonly now?: () => string;
}): Plugin {
  const inner = base.create(o);
  return {
    manifest: inner.manifest,
    setup(ctx) {
      const backend = ctx.get(graph);
      if (!backend) throw new Error("Missing graph");
      const wrapped = Object.create(ctx) as typeof ctx;
      wrapped.provide = ((token: unknown, service: unknown) => {
        if (token === entityAccount && typeof service === "object" && service !== null && "operations" in service) {
          const provider = service as OperationProvider;
          const operations = Object.freeze(
            provider.operations.map((op) => Object.freeze(guardAccountLink(op, backend, o.resolveScope))),
          );
          ctx.provide(token as typeof entityAccount, Object.freeze({ ...provider, operations }));
          return;
        }
        ctx.provide(token as typeof entityAccount, service as OperationProvider);
      }) as typeof ctx.provide;
      return inner.setup(wrapped);
    },
  };
}
