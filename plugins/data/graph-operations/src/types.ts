import {
  graphOperation,
  graphTypesInput,
  graphTypesResult,
  type GroundedWriteInput,
  type TypesInput,
} from "@madarch/contract-graph/operations";
import { typesSchema, writeSchema } from "./graph-operations.operation-schemas.ts";
import { groundableFields, groundedEntries } from "./grounded-create.ts";
import { managedFields, versioned } from "./write.ts";
import type {
  EntitySchemaMetadata as Schema,
  EntityWriteAction,
  OperationContext,
  OperationSchema,
  OperationSpec,
} from "@madarch/contract-operations";

type DirectedRelation = NonNullable<Schema["directedRelations"]>["outgoing"][number];
const SERVER_MANAGED_KEYS = new Set<string>([...managedFields, "evidence"]);

function prerequisites(schema: Schema, visible: ReadonlySet<string>) {
  const key = schema.keyEdge;
  const owner =
    key && (!key.optional || key.requiredForFill) && visible.has(key.target)
      ? [
          {
            relation: key.relationType,
            targetTypes: [key.target],
            minCount: 1,
            requiredWhen: (key.optional ? "fill" : "always") as "fill" | "always",
          },
        ]
      : [];
  const required = Object.entries(schema.relations?.required ?? {}).flatMap(([relation, rule]) => {
    const targetTypes = (typeof rule.target === "string" ? [rule.target] : rule.target).filter((type) =>
      visible.has(type),
    );
    return targetTypes.length
      ? [
          {
            relation,
            targetTypes,
            minCount: rule.count,
            requiredWhen: "always" as const,
            ...(rule.targetOwnerRelation ? { dependsOn: rule.targetOwnerRelation } : {}),
          },
        ]
      : [];
  });
  const seen = new Set([...owner, ...required].map((item) => item.relation));
  const lifecycle = (schema.grounding?.requiredRelations ?? []).flatMap((rule) => {
    if (!rule.relation || seen.has(rule.relation)) return [];
    const targetTypes = rule.targets.filter((type) => visible.has(type));
    if (!targetTypes.length) return [];
    const phases = rule.requiredFor?.length ? [...rule.requiredFor] : undefined;
    return [
      {
        relation: rule.relation,
        targetTypes,
        minCount: rule.count ?? 1,
        requiredWhen: (phases ? "lifecycle" : "always") as "lifecycle" | "always",
        ...(phases ? { requiredFor: phases } : {}),
        ...(rule.incoming !== undefined ? { direction: (rule.incoming ? "in" : "out") as "in" | "out" } : {}),
        ...(rule.parent ? { parent: true } : {}),
      },
    ];
  });
  return [...owner, ...required, ...lifecycle];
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

const UNAVAILABLE = { status: "unavailable" as const };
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

function schemaObjectProperties(schema: OperationSchema | undefined): Readonly<Record<string, unknown>> {
  if (!schema || typeof schema !== "object") return {};
  if ("properties" in schema && schema.properties && typeof schema.properties === "object") {
    return schema.properties as Readonly<Record<string, unknown>>;
  }
  return {};
}

function schemaObjectRequired(schema: OperationSchema | undefined): readonly string[] {
  if (!schema || typeof schema !== "object") return [];
  if ("required" in schema && Array.isArray(schema.required)) {
    return schema.required.filter((item): item is string => typeof item === "string");
  }
  return [];
}

function schemaPropType(prop: unknown): { type: string; nullable?: true; values?: readonly string[] } {
  if (!prop || typeof prop !== "object") return { type: "json" };
  const record = prop as Readonly<Record<string, unknown>>;
  const rawType = record["type"];
  const types = Array.isArray(rawType) ? rawType.filter((t): t is string => typeof t === "string") : [];
  const nullable = types.includes("null") ? (true as const) : undefined;
  const primary = typeof rawType === "string" ? rawType : (types.find((t) => t !== "null") ?? "json");
  const rawEnum = record["enum"];
  const values = Array.isArray(rawEnum) ? rawEnum.filter((v): v is string => typeof v === "string") : undefined;
  return {
    type: primary === "string" ? "text" : primary,
    ...(nullable ? { nullable } : {}),
    ...(values?.length ? { values } : {}),
  };
}

function groundingKinds(): { kind: string; required: string[] }[] {
  const createBranch = writeSchema.anyOf.find((branch) => branch.required.some((name) => name === "create"));
  const createProps = createBranch && "create" in createBranch.properties ? createBranch.properties.create : undefined;
  const grounding = createProps && "properties" in createProps ? createProps.properties.grounding : undefined;
  const branches = grounding && "anyOf" in grounding ? grounding.anyOf : [];
  return branches.flatMap((branch) => {
    const kindDef = branch.properties.kind;
    const kind = "enum" in kindDef ? kindDef.enum[0] : undefined;
    return typeof kind === "string" ? [{ kind, required: [...branch.required] }] : [];
  });
}
const GROUNDING_KINDS = groundingKinds();

function groundingSummary(schema: Schema, type: string, visible: ReadonlySet<string>, context: OperationContext) {
  const grounding = schema.grounding;
  if (!grounding) return undefined;
  const fields = groundableFields(type, context).map(({ field }) => field);
  const publication = grounding.publication?.values?.length
    ? {
        ...(grounding.publication.field ? { field: grounding.publication.field } : {}),
        values: [...grounding.publication.values],
      }
    : undefined;
  const allowedReferenceTargets = grounding.allowedReferenceTargets
    ? Object.fromEntries(
        Object.entries(grounding.allowedReferenceTargets).map(([field, types]) => [
          field,
          types.filter((target) => visible.has(target)),
        ]),
      )
    : undefined;
  return {
    kinds: GROUNDING_KINDS,
    ...(fields.length ? { fields } : {}),
    ...(publication ? { publication } : {}),
    ...(allowedReferenceTargets && Object.keys(allowedReferenceTargets).length ? { allowedReferenceTargets } : {}),
  };
}

function requiredRelationsSummary(schema: Schema, visible: ReadonlySet<string>) {
  const entries = Object.entries(schema.relations?.required ?? {}).flatMap(([relation, rule]) => {
    const targetTypes = (typeof rule.target === "string" ? [rule.target] : rule.target).filter((t) => visible.has(t));
    if (!targetTypes.length) return [];
    return [
      [
        relation,
        {
          count: rule.count,
          targetTypes,
          ...(rule.targetOwnerRelation ? { dependsOn: rule.targetOwnerRelation } : {}),
        },
      ] as const,
    ];
  });
  return entries.length ? Object.fromEntries(entries) : undefined;
}

function actionInputs(schema: Schema, type: string, visible: ReadonlySet<string>, context: OperationContext) {
  const writes = context.describeEntityWrites?.(type);
  if (!writes) return undefined;
  const isNative = !schema.fieldRules;
  const contract = isNative ? ("native" as const) : ("generic" as const);
  const items = (Object.entries(writes) as [EntityWriteAction, { operation: string; inputSchema: OperationSchema }][])
    .filter(([, desc]) => Boolean(desc))
    .map(([action, { operation, inputSchema }]) => {
      const props = schemaObjectProperties(inputSchema);
      const rawReq = schemaObjectRequired(inputSchema);
      const rawReqSet = new Set(rawReq);
      const genericReq = rawReq.filter((name) => !SERVER_MANAGED_KEYS.has(name));
      if (versioned(action) && Object.hasOwn(props, "expectedVersion") && !genericReq.includes("expectedVersion")) {
        genericReq.push("expectedVersion");
      }
      const genericReqSet = new Set(genericReq);
      const genericOptional = Object.keys(props).filter(
        (name) => !SERVER_MANAGED_KEYS.has(name) && !genericReqSet.has(name),
      );
      const enums = Object.fromEntries(
        Object.entries(props).flatMap(([name, def]) => {
          if (SERVER_MANAGED_KEYS.has(name)) return [];
          const { values } = schemaPropType(def);
          return values?.length ? [[name, [...values]] as const] : [];
        }),
      );
      const reqRelations =
        action === "create" && Object.hasOwn(props, "requiredRelations")
          ? requiredRelationsSummary(schema, visible)
          : undefined;
      const relationField =
        (action === "relation.link" || action === "relation.unlink") && Object.hasOwn(props, "relationType")
          ? "relationType"
          : undefined;
      const nativeOptional = Object.keys(props).filter((name) => !rawReqSet.has(name));
      const native = isNative
        ? {
            operation,
            required: rawReq,
            ...(nativeOptional.length ? { optional: nativeOptional } : {}),
            ...(relationField ? { relationField } : {}),
          }
        : undefined;
      return {
        action,
        operation,
        contract,
        required: genericReq,
        ...(genericOptional.length ? { optional: genericOptional } : {}),
        ...(Object.keys(enums).length ? { enums } : {}),
        ...(reqRelations ? { requiredRelations: reqRelations } : {}),
        ...(relationField ? { relationField } : {}),
        ...(native ? { native } : {}),
      };
    });
  return items.length ? items : undefined;
}

function inputFields(schema: Schema, type: string, visible: ReadonlySet<string>, context: OperationContext) {
  if (schema.fieldRules) {
    const fields = Object.entries(schema.fieldRules).map(([name, rule]) => ({
      name,
      type: rule.type,
      required: rule.requiredOnCreate ?? false,
      ...(rule.generatedOnCreate && { generatedOnCreate: true as const }),
      ...(rule.nullable && { nullable: true as const }),
      ...(rule.values && { values: rule.values }),
    }));
    const createProps = schemaObjectProperties(context.describeEntityWrites?.(type)?.create?.inputSchema);
    const hasOwnerInValidator = Object.hasOwn(createProps, "ownerId");
    if ((hasOwnerInValidator || schema.keyEdge) && schema.keyEdge && visible.has(schema.keyEdge.target)) {
      const reqList = schemaObjectRequired(context.describeEntityWrites?.(type)?.create?.inputSchema);
      const ownerRequired = context.describeEntityWrites?.(type)?.create
        ? reqList.includes("ownerId")
        : !schema.keyEdge.optional;
      fields.push({ name: "ownerId", type: "text", required: ownerRequired });
    }
    return fields;
  }
  const createSchema = context.describeEntityWrites?.(type)?.create?.inputSchema;
  const props = schemaObjectProperties(createSchema);
  const reqSet = new Set(schemaObjectRequired(createSchema));
  return Object.entries(props)
    .filter(([name]) => !SERVER_MANAGED_KEYS.has(name))
    .map(([name, def]) => {
      const { type: fieldType, nullable, values } = schemaPropType(def);
      return {
        name,
        type: fieldType,
        required: reqSet.has(name),
        ...(nullable ? { nullable } : {}),
        ...(values ? { values } : {}),
      };
    });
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
  const actions = actionInputs(schema, type, allowed, context);
  const grounding = groundingSummary(schema, type, allowed, context);
  return {
    ...common,
    title: schema.title ?? schema.menu ?? type,
    ...(schema.idPrefix && { idPrefix: schema.idPrefix }),
    fields: inputFields(schema, type, allowed, context),
    relations: common.relations.filter(({ targetTypes }) => targetTypes !== undefined),
    ...(actions && { actions }),
    ...(grounding && { grounding }),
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
  return schema ? detail(name, schema, allowed, context, compact) : UNAVAILABLE;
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
