import { graph } from "@madarch/contract-graph";
import type { OperationSpec } from "@madarch/contract-operations";
import type { Plugin, PluginContext } from "@madarch/plugin-api";
import { defineEntity, idInput } from "@madarch/entity-runtime";
import {
  dependentsInput,
  invalidateInput,
  orphansInput,
  pageInput,
  recheckSourceInput,
  statementUpdateInput,
} from "./statement.operation-schemas.ts";
import { schema } from "./schema.ts";
import { get, page, dependents } from "./queries.ts";
import { guardStatementRelation, guardStatementWrite } from "./write-policy.ts";
import { invalidate } from "./invalidate.ts";
import { recheck } from "./recheck.ts";
import { publicNode, record, redactFragmentRefsOnNodes, type Access, type Data } from "./sources.ts";
const base = defineEntity({
  ...schema,
  batching: false,
  universalWrites: ["create", "update", "relation.link", "relation.unlink", "confirm"],
});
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
const STATEMENT_OP_TITLES: Readonly<Record<string, readonly [string, string]>> = {
  page: ["List statement page", "Страница утверждений"],
  details: ["Read statement with source evidence", "Утверждение с доказательствами"],
  orphans: ["List orphan statements", "Утверждения без связей"],
  dependents: ["List dependent statements", "Зависимые утверждения"],
  invalidate: ["Invalidate statements", "Отзыв утверждений"],
  "recheck-source": ["Recheck statements from source", "Перепроверка утверждений по источнику"],
};
const custom = (
  ctx: PluginContext,
  o: Options,
  s: string,
  fn: Handler,
  inputSchema: OperationSpec["inputSchema"],
  mode: "read" | "write" = "read",
): OperationSpec => {
  const [en, ru] = STATEMENT_OP_TITLES[s] ?? [s, s];
  return {
    name: `statement.${s}`,
    description: s,
    locales: { en: { title: en }, ru: { title: ru } },
    permission: `statement.${mode}`,
    entityKind: schema.kind,
    mode,
    inputSchema,
    handler: query(ctx, o, fn),
  };
};
const simpleRead =
  (op: OperationSpec): Handler =>
  async (a, raw) => {
    const result = await op.handler(raw, { ...a.context, signal: a.signal });
    if (result === null) return null;
    const r = record(result);
    const rows = r["items"];
    if (Array.isArray(rows)) {
      const items = await redactFragmentRefsOnNodes(
        a,
        rows.map((row) => publicNode(record(row))),
      );
      return { items, total: r["total"] };
    }
    const [entity] = await redactFragmentRefsOnNodes(a, [publicNode(record(r["entity"]))]);
    return { entity };
  };
const withExpectedApprovalSchema = (op: OperationSpec): OperationSpec => ({ ...op, inputSchema: statementUpdateInput });
const WRITES = new Set(["statement.update", "statement.create", "statement.upsert"]);
function decorate(ctx: PluginContext, o: Options, op: OperationSpec): OperationSpec {
  if (op.name === "statement.get") return { ...op, handler: query(ctx, o, get) };
  if (op.name === "statement.schema") return op;
  if (op.mode === "read") return { ...op, handler: query(ctx, o, simpleRead(op)) };
  if (op.name.startsWith("statement.relation.")) return { ...op, handler: query(ctx, o, guardStatementRelation(op)) };
  if (!WRITES.has(op.name)) return op;
  const guarded = { ...op, handler: query(ctx, o, guardStatementWrite(op)) };
  return op.name === "statement.update" ? withExpectedApprovalSchema(guarded) : guarded;
}
export function createEntityStatement(o: Options): Plugin {
  const plugin = base.create(o);
  const extra = (ctx: PluginContext) => [
    custom(ctx, o, "details", get, idInput),
    custom(ctx, o, "page", page, pageInput),
    custom(ctx, o, "orphans", (a, i) => page(a, i, true), orphansInput),
    custom(ctx, o, "dependents", dependents, dependentsInput),
    custom(ctx, o, "invalidate-source", invalidate, invalidateInput, "write"),
    custom(ctx, o, "recheck-source", recheck, recheckSourceInput, "write"),
  ];
  const wrap = (ctx: PluginContext, v: unknown) => {
    const p = v as NonNullable<typeof entityStatement.type>;
    return ctx.provide(entityStatement, {
      ...p,
      operations: [...p.operations.map((op) => decorate(ctx, o, op)), ...extra(ctx)],
    });
  };
  return { ...plugin, setup: (ctx) => plugin.setup({ ...ctx, provide: (_t, v) => wrap(ctx, v) }) };
}
export { prepareProposedStatement } from "./intake.ts";
