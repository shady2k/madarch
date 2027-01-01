import {
  graphOperation,
  graphTypesInput,
  graphTypesResult,
  type GroundedWriteInput,
  type TypesInput,
} from "@madarch/contract-graph/operations";
import { typesSchema } from "./graph-operations.operation-schemas.ts";
import { groundedEntries } from "./grounded-create.ts";
import type {
  EntitySchemaMetadata as Schema,
  EntityWriteAction,
  OperationContext,
  OperationSpec,
} from "@madarch/contract-operations";

type DirectedRelation = NonNullable<Schema["directedRelations"]>["outgoing"][number];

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
  if (scope && !scope.includes("*")) {
    return {
      status: "unavailable" as const,
      hint: { code: "check_grant" as const, commands: ["madarch connect", "madarch connect-mcp"] },
    };
  }
  return {
    status: "unavailable" as const,
    reason: "Type is not registered or enabled.",
    nextAction: "Run madarch types to list enabled types.",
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

function schemaPresentation(schema: Schema) {
  const fields = { ...schema };
  // The collection owns the merged locale dictionary; the entity copy adds no labels.
  if (schema.collection?.locales) Reflect.deleteProperty(fields, "locales");
  if (schema.collection) {
    const collection = { ...schema.collection };
    Reflect.deleteProperty(collection, "schemaOperation");
    Reflect.deleteProperty(collection, "detail");
    fields.collection = collection;
  }
  return fields;
}

function scopedSchema(schema: Schema, allowed: ReadonlySet<string>) {
  const fields = schemaPresentation(schema);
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

const requirementExample: GroundedWriteInput = {
  key: "receipt-requirement-example",
  create: {
    type: "requirement",
    input: { statement: "After saving a change, show its receipt.", status: "draft" },
    grounding: {
      kind: "quote",
      text: "I need a receipt when I save a change.",
      author: "Example user",
      context: "Interview",
    },
  },
};

function writeExampleFor(type: string, visible: ReadonlySet<string>, context: OperationContext) {
  if (type !== requirementExample.create.type) return {};
  const entries = groundedEntries(requirementExample, context, []);
  if (
    !entries.length ||
    !entries.every(({ type, action }) => visible.has(type) && context.canPlanEntityWrite?.(type, action))
  )
    return {};
  return {
    writeExample: requirementExample,
    examples: { cli: `madarch write --stdin --json <<'JSON'\n${JSON.stringify(requirementExample)}\nJSON` },
  };
}

function inputFields(schema: Schema, visible: ReadonlySet<string>) {
  const fields = Object.entries(schema.fieldRules ?? {}).map(([name, rule]) => ({
    name,
    type: rule.type,
    required: rule.requiredOnCreate ?? false,
    ...(rule.generatedOnCreate && { generatedOnCreate: true as const }),
    ...(rule.nullable && { nullable: true as const }),
    ...(rule.values && { values: rule.values }),
  }));
  if (schema.keyEdge && visible.has(schema.keyEdge.target))
    fields.push({ name: "ownerId", type: "text", required: !schema.keyEdge.optional });
  return fields;
}

function detail(
  type: string,
  schema: Schema,
  allowed: ReadonlySet<string>,
  context: OperationContext,
  compact: boolean,
) {
  const common = { type, prerequisites: prerequisites(schema, allowed), relations: relations(schema, allowed) };
  if (!compact) return { ...common, schema: scopedSchema(schema, allowed) };
  return {
    ...common,
    title: schema.title ?? schema.menu ?? type,
    ...(schema.idPrefix && { idPrefix: schema.idPrefix }),
    fields: inputFields(schema, allowed),
    relations: common.relations.filter(({ targetTypes }) => targetTypes !== undefined),
    ...writeExampleFor(type, allowed, context),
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

function matchesType(id: string, title: string, prefix: string | undefined, needle: string) {
  return [id, title].some((value) => value.toLowerCase().includes(needle)) || prefix?.toLowerCase().startsWith(needle);
}

function listTypes(
  visible: ReadonlyMap<string, Schema>,
  query: string | undefined,
  context: OperationContext,
  compact: boolean,
) {
  const needle = query?.toLowerCase() ?? "";
  const includeCollection = !compact && query === undefined;
  const types = [...visible]
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([id, schema]) => {
      const title = schema.title ?? schema.menu ?? id;
      if (!matchesType(id, title, schema.idPrefix, needle)) return [];
      return [
        {
          type: id,
          title,
          ...(schema.kind && { entityKind: schema.kind }),
          ...(includeCollection && describeCollection(schema, id, context)),
        },
      ];
    });
  if (query === undefined) return { types };
  const next = types.length === 1 ? (types[0]?.type ?? "<type>") : "<type>";
  return { types, next: `madarch types ${next} --json` };
}

function describeType(
  name: string,
  visible: ReadonlyMap<string, Schema>,
  allowed: ReadonlySet<string>,
  context: OperationContext,
  compact: boolean,
) {
  const schema = visible.get(name);
  return schema ? detail(name, schema, allowed, context, compact) : unavailable(context);
}

function discoverMany(
  names: readonly string[],
  visible: ReadonlyMap<string, Schema>,
  allowed: ReadonlySet<string>,
  context: OperationContext,
  compact: boolean,
) {
  return {
    results: names.map((name) => {
      const result = describeType(name, visible, allowed, context, compact);
      return "type" in result ? result : { type: name, ...result };
    }),
  };
}

function isCompactVia(context: OperationContext) {
  return context.audit?.via === "cli" || context.audit?.via === "mcp";
}

function discover(input: TypesInput, context: OperationContext) {
  const visible = context.visibleEntitySchemas?.() ?? new Map<string, never>();
  const allowed = new Set(visible.keys());
  const compact = isCompactVia(context);
  if ("types" in input) return discoverMany(input.types, visible, allowed, context, compact);
  if ("type" in input) return describeType(input.type, visible, allowed, context, compact);
  return listTypes(visible, "query" in input ? input.query : undefined, context, compact);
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
