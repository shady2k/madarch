import { graphOperation, graphTypesInput, graphTypesResult, type TypesInput } from "@madarch/contract-graph/operations";
import { typesSchema } from "./graph-operations.operation-schemas.ts";
import { groundedRequirementExample } from "./write.ts";
import type {
  EntityDependencies,
  EntityWriteAction,
  OperationContext,
  OperationSpec,
} from "@madarch/contract-operations";

type Requirement = { target: string | readonly string[]; count: number; targetOwnerRelation?: string };
type DirectedRelation = { relation?: string; from: string; to: string };
type GroundingRelation = {
  targets: readonly string[];
  targetContext?: Readonly<Record<string, readonly { target: string }[]>>;
};
type Schema = {
  title?: string;
  kind?: string;
  collection?: NonNullable<OperationSpec["collection"]>;
  menu?: string;
  idPrefix?: string;
  keyEdge?: { target: string; relationType: string; optional?: boolean; requiredForFill?: boolean };
  dag?: EntityDependencies;
  directedRelations?: { outgoing: readonly DirectedRelation[]; inverse: readonly DirectedRelation[] };
  grounding?: {
    requiredRelations?: readonly GroundingRelation[];
    allowedReferenceTargets?: Readonly<Record<string, readonly string[]>>;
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

function directionTargets(schema: Schema, direction: "in" | "out") {
  const directed = schema.directedRelations;
  if (directed)
    return direction === "out"
      ? normalizedTargets(directed.outgoing, "to")
      : normalizedTargets(directed.inverse, "from");
  return new Map(
    Object.entries(schema.relations?.endpoints ?? {}).map(([name, [from, to]]) => [
      name,
      new Set(direction === "out" ? to : from),
    ]),
  );
}

function normalizedTargets(edges: readonly DirectedRelation[], target: "from" | "to") {
  const byRelation = new Map<string, Set<string>>();
  for (const edge of edges) {
    const { relation } = edge;
    if (!relation) continue;
    const targets = byRelation.get(relation) ?? new Set<string>();
    targets.add(edge[target]);
    byRelation.set(relation, targets);
  }
  return byRelation;
}

function relations(schema: Schema, visible: ReadonlySet<string>) {
  return (["in", "out"] as const).flatMap((direction) => {
    const targets = directionTargets(schema, direction);
    return [...new Set([...(schema.relations?.[direction] ?? []), ...targets.keys()])].flatMap((relation) => {
      const declared = targets.get(relation);
      const targetTypes = declared && [...declared].filter((type) => visible.has(type));
      if (targetTypes?.length === 0) return [];
      return [{ relation, direction, ...(targetTypes ? { targetTypes } : {}) }];
    });
  });
}

function projectGrounding(grounding: NonNullable<Schema["grounding"]>, allowed: ReadonlySet<string>) {
  const { requiredRelations, allowedReferenceTargets, ...rest } = grounding;
  return {
    ...rest,
    ...(requiredRelations && {
      requiredRelations: requiredRelations.flatMap(({ targets, targetContext, ...rule }) => {
        const visible = targets.filter((target) => allowed.has(target));
        if (!visible.length) return [];
        const contexts = Object.entries(targetContext ?? {}).filter(
          ([type, steps]) => allowed.has(type) && steps.every(({ target }) => allowed.has(target)),
        );
        return [{ ...rule, targets: visible, ...(contexts.length && { targetContext: Object.fromEntries(contexts) }) }];
      }),
    }),
    ...(allowedReferenceTargets && {
      allowedReferenceTargets: Object.fromEntries(
        Object.entries(allowedReferenceTargets).map(([field, types]) => [
          field,
          types.filter((type) => allowed.has(type)),
        ]),
      ),
    }),
  };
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

function visibleRelationIds(schema: Schema, direction: "in" | "out", allowed: ReadonlySet<string>) {
  const targets = directionTargets(schema, direction);
  return (schema.relations?.[direction] ?? []).filter((id) => {
    const declared = targets.get(id);
    return !declared || [...declared].some((target) => allowed.has(target));
  });
}

function scopedRelations(schema: Schema, rules: NonNullable<Schema["relations"]>, allowed: ReadonlySet<string>) {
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
    in: visibleRelationIds(schema, "in", allowed),
    out: visibleRelationIds(schema, "out", allowed),
    managed: rules.managed ?? [],
    keyOnly: rules.keyOnly ?? [],
    exact: rules.exact?.filter(({ to }) => allowed.has(to)) ?? [],
    endpoints: Object.fromEntries(endpoints),
    required: Object.fromEntries(required),
  };
}

function scopedSchema(schema: Schema, allowed: ReadonlySet<string>) {
  const fields = { ...schema };
  if (schema.relations) fields.relations = scopedRelations(schema, schema.relations, allowed);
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
  if (fields.grounding) fields.grounding = projectGrounding(fields.grounding, allowed);
  return fields;
}

function detail(type: string, schema: Schema, allowed: ReadonlySet<string>, context: OperationContext) {
  const writeExample = type === "requirement" ? groundedRequirementExample(context, allowed) : undefined;
  return {
    type,
    schema: scopedSchema(schema, allowed),
    prerequisites: prerequisites(schema, allowed),
    relations: relations(schema, allowed),
    ...(writeExample && { writeExample }),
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

function discover({ type, query }: TypesInput, context: OperationContext) {
  const visible = context.visibleEntitySchemas?.() ?? new Map<string, never>();
  if (type !== undefined) {
    const schema = visible.get(type) as Schema | undefined;
    return schema ? detail(type, schema, new Set(visible.keys()), context) : unavailable(context);
  }
  const needle = query?.toLowerCase() ?? "";
  const types = [...visible]
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([id, raw]) => {
      const schema = raw as Schema;
      const title = schema.title ?? schema.menu ?? id;
      const matches =
        [id, title].some((value) => value.toLowerCase().includes(needle)) ||
        schema.idPrefix?.toLowerCase().startsWith(needle);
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

export const typesOperation: OperationSpec = graphOperation.types.implement({
  description: "List, search or describe enabled entity types without reading graph records.",
  locales: { en: { title: "Entity types" }, ru: { title: "Типы сущностей" } },
  permission: "graph.read",
  mode: "read",
  inputSchema: typesSchema,
  validate: (raw) => graphTypesInput.safeParse(raw).success,
  parseInput: (raw) => graphTypesInput.parse(raw),
  handler: (input, context) => Promise.resolve(graphTypesResult.parse(discover(input, context))),
});
