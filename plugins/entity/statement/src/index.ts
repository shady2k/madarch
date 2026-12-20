import { graph } from "@madarch/contract-graph";
import type { OperationSpec } from "@madarch/contract-operations";
import type { Plugin, PluginContext } from "@madarch/plugin-api";
import { defineEntity, type Node } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";
import { get, page, dependents } from "./queries.ts";
import { invalidate } from "./invalidate.ts";
import { object, publicNode, record, sourceNodes, string, type Access, type Data } from "./sources.ts";

const base = defineEntity(schema);
export const entityStatement = base.token;
type Options = Parameters<typeof base.create>[0];
type Handler = (a: Access, i: Data) => Promise<unknown>;
const query =
  (ctx: PluginContext, o: Options, fn: Handler): OperationSpec["handler"] =>
  (input, context) => {
    const backend = ctx.get(graph);
    if (!backend) throw new Error("Missing graph");
    const signal = AbortSignal.any([ctx.signal, context.signal]);
    signal.throwIfAborted();
    const now = o.now ?? (() => new Date().toISOString());
    return fn({ graph: backend, scope: o.resolveScope(context), signal, context, now }, record(input));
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
const project = (v: unknown) => {
  const n = record(v);
  return publicNode(n as Node);
};
async function simpleRead(op: OperationSpec, raw: unknown, c: Parameters<OperationSpec["handler"]>[1]) {
  const result = await op.handler(raw, c);
  if (result === null) return null;
  const r = record(result);
  if (Array.isArray(r["items"])) return { items: (r["items"] as unknown[]).map(project), total: r["total"] };
  return { entity: project(r["entity"]) };
}
function validateFields(raw: Data) {
  if (Object.hasOwn(raw, "language")) Intl.getCanonicalLocales(string(raw["language"]));
  if (raw["authorKind"] === "agent" || raw["fillMode"] === "agent") {
    if (raw["acceptance"] !== "proposed") throw new Error("Agent statements must be proposed");
  }
  if (Object.hasOwn(raw, "evidence")) throw new Error("Use grounded-in relations for evidence");
}
function prepareLink(i: Data, now: () => string): Data {
  const evidence = i["evidence"];
  if (i["relationType"] === "grounded-in" && evidence === undefined) throw new Error("Evidence required");
  return object(evidence) ? { ...i, evidence: { verifiedAt: now(), ...evidence } } : i;
}
function decorate(ctx: PluginContext, o: Options, op: OperationSpec): OperationSpec {
  if (op.name === "statement.get") return { ...op, handler: query(ctx, o, get) };
  if (op.name === "statement.schema") return op;
  if (op.mode === "read") return { ...op, handler: (raw, c) => simpleRead(op, raw, c) };
  return {
    ...op,
    handler: async (raw, c) => {
      const i = record(raw);
      if (op.name === "statement.relation.link")
        return op.handler(prepareLink(i, o.now ?? (() => new Date().toISOString())), c);
      if (op.name === "statement.update") await validatePatch(ctx, o, i, c);
      else if (op.name !== "statement.relation.unlink") validateFields(i);
      return op.handler(i, c);
    },
  };
}
async function validatePatch(ctx: PluginContext, o: Options, i: Data, c: Parameters<OperationSpec["handler"]>[1]) {
  const patch = record(i["patch"]);
  await query(ctx, o, async (a) => {
    const node = (await sourceNodes(a, [string(i["id"])])).get(string(i["id"]));
    validateFields({ ...node, ...patch });
  })(i, c);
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
