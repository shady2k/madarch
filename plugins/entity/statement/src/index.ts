import { graph } from "@madarch/contract-graph";
import type { OperationSpec } from "@madarch/contract-operations";
import type { Plugin, PluginContext } from "@madarch/plugin-api";
import { defineEntity } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";
import { get, page, dependents } from "./queries.ts";
import { guardStatementWrite, prepareLink } from "./write-policy.ts";
import { invalidate } from "./invalidate.ts";
import { publicNode, record, type Access, type Data } from "./sources.ts";
const base = defineEntity(schema);
export const entityStatement = base.token;
type Options = Parameters<typeof base.create>[0];
type Handler = (a: Access, i: Data) => Promise<unknown>;
const now = () => new Date().toISOString();
const query =
  (ctx: PluginContext, o: Options, fn: Handler): OperationSpec["handler"] =>
  (input, context) => {
    const backend = ctx.get(graph);
    if (!backend) throw new Error("Missing graph");
    const signal = AbortSignal.any([ctx.signal, context.signal]);
    signal.throwIfAborted();
    return fn({ graph: backend, scope: o.resolveScope(context), signal, context, now: o.now ?? now }, record(input));
  };
const custom = (
  ctx: PluginContext,
  o: Options,
  suffix: string,
  fn: Handler,
  mode: "read" | "write" = "read",
): OperationSpec => ({
  name: `statement.${suffix}`,
  description: suffix,
  permission: `statement.${mode}`,
  entityKind: schema.kind,
  mode,
  inputSchema: { parse: (v) => record(v ?? {}) },
  handler: query(ctx, o, fn),
});
const project = (v: unknown) => publicNode(record(v));
async function simpleRead(op: OperationSpec, raw: unknown, c: Parameters<OperationSpec["handler"]>[1]) {
  const result = await op.handler(raw, c);
  if (result === null) return null;
  const r = record(result);
  if (Array.isArray(r["items"])) return { items: (r["items"] as unknown[]).map(project), total: r["total"] };
  return { entity: project(r["entity"]) };
}
function decorate(ctx: PluginContext, o: Options, op: OperationSpec): OperationSpec {
  if (op.name === "statement.get") return { ...op, handler: query(ctx, o, get) };
  if (op.name === "statement.schema") return op;
  if (op.mode === "read") return { ...op, handler: (raw, c) => simpleRead(op, raw, c) };
  if (op.name === "statement.relation.link")
    return { ...op, handler: (raw, c) => op.handler(prepareLink(record(raw), o.now ?? now), c) };
  if (["statement.update", "statement.create", "statement.upsert"].includes(op.name))
    return { ...op, handler: query(ctx, o, guardStatementWrite(op)) };
  return op;
}
export function createEntityStatement(o: Options): Plugin {
  const plugin = base.create(o);
  return {
    ...plugin,
    setup: (ctx) =>
      plugin.setup({
        ...ctx,
        provide: (_token, value) => {
          const provider = value as NonNullable<typeof entityStatement.type>;
          const operations = [
            ...provider.operations.map((op) => decorate(ctx, o, op)),
            custom(ctx, o, "page", page),
            custom(ctx, o, "orphans", (a, i) => page(a, i, true)),
            custom(ctx, o, "dependents", dependents),
            custom(ctx, o, "invalidate-source", invalidate, "write"),
          ];
          return ctx.provide(entityStatement, { ...provider, operations });
        },
      }),
  };
}
