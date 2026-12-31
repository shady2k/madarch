import { graphOperation } from "@madarch/contract-graph/operations";
import { typesSchema } from "./graph-operations.operation-schemas.ts";
import type {
  EntityDependencies,
  EntityWriteAction,
  OperationContext,
  OperationSpec,
} from "@madarch/contract-operations";

type Input = { type?: string; query?: string };
type Requirement = { target: string | readonly string[]; count: number; targetOwnerRelation?: string };
type Schema = {
  title?: string;
  kind?: string;
  collection?: NonNullable<OperationSpec["collection"]>;
  menu?: string;
  idPrefix?: string;
  keyEdge?: { target: string; relationType: string; optional?: boolean; requiredForFill?: boolean };
  dag?: EntityDependencies;
  directedRelations?: {
    outgoing: readonly { from: string; to: string }[];
    inverse: readonly { from: string; to: string }[];
  };
  relations?: {
    exact?: readonly { relation: string; to: string }[];
    managed?: readonly string[];
    keyOnly?: readonly string[];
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

function visibleRelationIds(
  rules: NonNullable<Schema["relations"]>,
  direction: "in" | "out",
  allowed: ReadonlySet<string>,
) {
  return (rules[direction] ?? []).filter(
    (id) => relationTargets({ relations: rules }, id, direction, allowed)?.length !== 0,
  );
}

function scopedRelations(rules: NonNullable<Schema["relations"]>, allowed: ReadonlySet<string>) {
  const targets = (types: readonly string[]) => types.filter((type) => allowed.has(type));
  const endpoints = Object.entries(rules.endpoints ?? {}).flatMap(([id, [from, to]]) => {
    const left = targets(from);
    const right = targets(to);
    return left.length && right.length ? [[id, [left, right]] as const] : [];
  });
  const required = Object.entries(rules.required ?? {}).flatMap(([id, rule]) => {
    const visible = targets(typeof rule.target === "string" ? [rule.target] : rule.target);
    return visible.length ? [[id, { ...rule, target: visible }] as const] : [];
  });
  return {
    in: visibleRelationIds(rules, "in", allowed),
    out: visibleRelationIds(rules, "out", allowed),
    managed: rules.managed ?? [],
    keyOnly: rules.keyOnly ?? [],
    exact: rules.exact?.filter(({ to }) => allowed.has(to)) ?? [],
    endpoints: Object.fromEntries(endpoints),
    required: Object.fromEntries(required),
  };
}

function detail(type: string, schema: Schema, allowed: ReadonlySet<string>) {
  const fields = { ...schema };
  if (schema.relations) fields.relations = scopedRelations(schema.relations, allowed);
  if (schema.directedRelations) {
    const visibleEdge = ({ from, to }: { from: string; to: string }) => allowed.has(from) && allowed.has(to);
    fields.directedRelations = {
      outgoing: schema.directedRelations.outgoing.filter(visibleEdge),
      inverse: schema.directedRelations.inverse.filter(visibleEdge),
    };
  }
  if (schema.dag) {
    fields.dag = {
      ...schema.dag,
      dependencies: schema.dag.dependencies.flatMap((dependency) => {
        const targets = dependency.targets.filter((target) => allowed.has(target));
        return targets.length ? [{ ...dependency, targets }] : [];
      }),
    };
  }
  if (fields.keyEdge && !allowed.has(fields.keyEdge.target)) delete fields.keyEdge;
  return {
    type,
    schema: fields,
    prerequisites: prerequisites(schema, allowed),
    relations: relations(schema, allowed),
    examples: { cli: `madarch types ${type} --json`, mcp: { name: "madarch_types", arguments: { type } } },
  };
}

const collectionActions = [
  "create",
  "update",
  "relation.link",
  "relation.unlink",
] as const satisfies readonly EntityWriteAction[];

function describeCollection(schema: Schema, type: string, context: OperationContext) {
  if (!schema.collection) return {};
  const actions = collectionActions.filter((action) => context.resolveEntityWrite?.(type, action) !== undefined);
  return { collection: { ...schema.collection, ...(context.resolveEntityWrite && { actions }) } };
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
    .flatMap(([id, raw]) => {
      const schema = raw as Schema;
      const title = schema.title ?? schema.menu ?? id;
      const matches = [id, title, schema.idPrefix].some((value) => value?.toLowerCase().includes(needle));
      if (!matches) return [];
      return [
        {
          type: id,
          title,
          ...(schema.kind && { entityKind: schema.kind }),
          ...describeCollection(schema, id, context),
        },
      ];
    });
  return { types };
}

export const typesOperation: OperationSpec = {
  name: graphOperation.types.name,
  description: "List, search or describe enabled entity types without reading graph records.",
  locales: { en: { title: "Entity types" }, ru: { title: "Типы сущностей" } },
  permission: "graph.read",
  mode: "read",
  inputSchema: typesSchema,
  validate: (raw) => Object.keys(raw as Input).length <= 1,
  handler: (raw, context) => Promise.resolve(discover(raw as Input, context)),
};
