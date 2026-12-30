import { typesSchema } from "./graph-operations.operation-schemas.ts";
import type { OperationContext, OperationSpec } from "@madarch/contract-operations";

type Input = { type?: string; query?: string };
type Requirement = { target: string | readonly string[]; count: number; targetOwnerRelation?: string };
type Schema = {
  title?: string;
  menu?: string;
  keyEdge?: { target: string; relationType: string; optional?: boolean };
  relations?: {
    in?: readonly string[];
    out?: readonly string[];
    required?: Readonly<Record<string, Requirement>>;
    endpoints?: Readonly<Record<string, readonly [readonly string[], readonly string[]]>>;
  };
};

function prerequisites(schema: Schema, visible: ReadonlySet<string>) {
  const key = schema.keyEdge;
  const owner =
    key && !key.optional && visible.has(key.target)
      ? [{ relation: key.relationType, targetTypes: [key.target], minCount: 1, requiredWhen: "always" }]
      : [];
  return [
    ...owner,
    ...Object.entries(schema.relations?.required ?? {}).flatMap(([relation, rule]) => {
      const targetTypes = (typeof rule.target === "string" ? [rule.target] : rule.target).filter((type) =>
        visible.has(type),
      );
      return targetTypes.length
        ? [
            {
              relation,
              targetTypes,
              minCount: rule.count,
              requiredWhen: "always",
              ...(rule.targetOwnerRelation ? { dependsOn: rule.targetOwnerRelation } : {}),
            },
          ]
        : [];
    }),
  ];
}

function relations(schema: Schema, visible: ReadonlySet<string>) {
  return (["in", "out"] as const).flatMap((direction) =>
    (schema.relations?.[direction] ?? []).flatMap((relation) => {
      const endpoints = schema.relations?.endpoints?.[relation];
      const targets = endpoints?.[direction === "out" ? 1 : 0];
      const targetTypes = targets?.filter((type) => visible.has(type));
      return targetTypes?.length === 0 ? [] : [{ relation, direction, ...(targetTypes ? { targetTypes } : {}) }];
    }),
  );
}

async function discover({ type, query }: Input, context: OperationContext) {
  const visible = new Map(
    (context.describeWorkspaceReads?.() ?? []).flatMap((entry) => {
      const match = /^([a-z][a-z0-9-]*)\.schema$/.exec(entry.name);
      return entry.entityKind && match?.[1] ? [[match[1], entry] as const] : [];
    }),
  );
  const invoke = context.invoke;
  if (!invoke) throw new Error("Missing operation context");
  if (type !== undefined) {
    const entry = visible.get(type);
    if (!entry)
      return {
        status: "unavailable",
        ...(context.principal.types && !context.principal.types.includes("*")
          ? { hint: { code: "check_grant", commands: ["madarch connect", "madarch connect-mcp"] } }
          : {}),
      };
    const schema = (await invoke(entry.name, {}, context.signal)) as Schema;
    const { keyEdge, relations: _relations, ...fields } = schema;
    const allowed = new Set(visible.keys());
    return {
      type,
      schema: { ...fields, ...(keyEdge && allowed.has(keyEdge.target) ? { keyEdge } : {}) },
      prerequisites: prerequisites(schema, allowed),
      relations: relations(schema, allowed),
      examples: { cli: `madarch types ${type} --json`, mcp: { name: "madarch_types", arguments: { type } } },
    };
  }
  const needle = query?.toLowerCase() ?? "";
  const types = await Promise.all(
    [...visible.keys()].sort().map(async (id) => {
      const schema = (await invoke(visible.get(id)!.name, {}, context.signal)) as Schema;
      return { type: id, title: schema.title ?? schema.menu ?? id };
    }),
  );
  return { types: types.filter((item) => item.type.includes(needle) || item.title.toLowerCase().includes(needle)) };
}

export const typesOperation: OperationSpec = {
  name: "graph.types",
  description: "List, search or describe enabled entity types without reading graph records.",
  locales: { en: { title: "Entity types" }, ru: { title: "Типы сущностей" } },
  permission: "graph.read",
  mode: "read",
  inputSchema: typesSchema,
  validate: (raw) => Object.keys(raw as Input).length <= 1,
  handler: (raw, context) => discover(raw as Input, context),
};
