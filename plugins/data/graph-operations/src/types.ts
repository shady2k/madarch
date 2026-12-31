import { typesSchema } from "./graph-operations.operation-schemas.ts";
import type { OperationContext, OperationSpec } from "@madarch/contract-operations";

type Input = { type?: string; query?: string };
type Requirement = { target: string | readonly string[]; count: number; targetOwnerRelation?: string };
type Schema = {
  title?: string;
  menu?: string;
  keyEdge?: { target: string; relationType: string; optional?: boolean; requiredForFill?: boolean };
  dag?: unknown;
  directedRelations?: unknown;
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
    key && (!key.optional || key.requiredForFill) && visible.has(key.target)
      ? [
          {
            relation: key.relationType,
            targetTypes: [key.target],
            minCount: 1,
            requiredWhen: key.optional ? "fill" : "always",
          },
        ]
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

function relationTargets(schema: Schema, relation: string, direction: "in" | "out", visible: ReadonlySet<string>) {
  const endpoints = schema.relations?.endpoints?.[relation];
  return endpoints?.[direction === "out" ? 1 : 0].filter((type) => visible.has(type));
}

function relations(schema: Schema, visible: ReadonlySet<string>) {
  return (["in", "out"] as const).flatMap((direction) =>
    (schema.relations?.[direction] ?? []).flatMap((relation) => {
      const targetTypes = relationTargets(schema, relation, direction, visible);
      if (targetTypes?.length === 0) return [];
      return [{ relation, direction, ...(targetTypes ? { targetTypes } : {}) }];
    }),
  );
}

function unavailable(context: OperationContext) {
  const scope = context.principal.types;
  return {
    status: "unavailable",
    ...(scope && !scope.includes("*")
      ? { hint: { code: "check_grant", commands: ["madarch connect", "madarch connect-mcp"] } }
      : {}),
  };
}

function detail(type: string, schema: Schema, allowed: ReadonlySet<string>) {
  const fields = { ...schema };
  // Publish related types only through the scoped projections below.
  delete fields.relations;
  delete fields.directedRelations;
  delete fields.dag;
  if (fields.keyEdge && !allowed.has(fields.keyEdge.target)) delete fields.keyEdge;
  return {
    type,
    schema: fields,
    prerequisites: prerequisites(schema, allowed),
    relations: relations(schema, allowed),
    examples: { cli: `madarch types ${type} --json`, mcp: { name: "madarch_types", arguments: { type } } },
  };
}

function discover({ type, query }: Input, context: OperationContext) {
  const visible = context.visibleEntitySchemas?.() ?? new Map<string, Readonly<Record<string, unknown>>>();
  if (type !== undefined) {
    const schema = visible.get(type) as Schema | undefined;
    return schema ? detail(type, schema, new Set<string>(visible.keys())) : unavailable(context);
  }
  const needle = query?.toLowerCase() ?? "";
  const types = [...visible]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([id, raw]) => {
      const schema = raw as Schema;
      return { type: id, title: schema.title ?? schema.menu ?? id };
    });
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
  handler: (raw, context) => Promise.resolve(discover(raw as Input, context)),
};
