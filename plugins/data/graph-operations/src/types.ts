import { typesSchema } from "./graph-operations.operation-schemas.ts";
import { groundedRequirementExample } from "./write.ts";
import type { OperationContext, OperationDescriptor, OperationSpec } from "@madarch/contract-operations";

type Input = { type?: string; query?: string };
type Requirement = { target: string | readonly string[]; count: number; targetOwnerRelation?: string };
type DirectedRelation = { relation?: string; from: string; to: string };
type GroundingRelation = {
  targets: readonly string[];
  targetContext?: Readonly<Record<string, readonly { target: string }[]>>;
};
type Schema = {
  title?: string;
  menu?: string;
  idPrefix?: string;
  keyEdge?: { target: string; relationType: string; optional?: boolean; requiredForFill?: boolean };
  dag?: unknown;
  directedRelations?: { outgoing: readonly DirectedRelation[]; inverse: readonly DirectedRelation[] };
  grounding?: {
    requiredRelations?: readonly GroundingRelation[];
    allowedReferenceTargets?: Readonly<Record<string, readonly string[]>>;
  };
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

function catalog(context: OperationContext) {
  const types = context.principal.types;
  const scoped = types && !types.includes("*") ? new Set(types) : undefined;
  return new Map(
    (context.describeWorkspaceReads?.() ?? []).flatMap((entry) => {
      const match = /^([a-z][a-z0-9-]*)\.schema$/.exec(entry.name);
      const kind = entry.registeredEntityKind;
      return kind && match?.[1] && (!scoped || scoped.has(kind)) ? [[match[1], entry] as const] : [];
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

function detail(type: string, schema: Schema, allowed: ReadonlySet<string>, context: OperationContext) {
  const fields = { ...schema };
  // Publish related types only through the scoped projections below.
  delete fields.relations;
  delete fields.directedRelations;
  delete fields.dag;
  if (fields.keyEdge && !allowed.has(fields.keyEdge.target)) delete fields.keyEdge;
  if (fields.grounding) fields.grounding = projectGrounding(fields.grounding, allowed);
  const writeExample = type === "requirement" ? groundedRequirementExample(context, allowed) : undefined;
  return {
    type,
    schema: fields,
    prerequisites: prerequisites(schema, allowed),
    relations: relations(schema, allowed),
    examples: { cli: `madarch types ${type} --json`, mcp: { name: "madarch_types", arguments: { type } } },
    ...(writeExample && { writeExample }),
  };
}

function readSchema(context: OperationContext, entry: OperationDescriptor): Promise<Schema> {
  if (!context.invoke) throw new Error("Missing operation context");
  return context.invoke(entry.name, {}, context.signal) as Promise<Schema>;
}

async function discover({ type, query }: Input, context: OperationContext) {
  const visible = catalog(context);
  if (type !== undefined) {
    const entry = visible.get(type);
    return entry
      ? detail(type, await readSchema(context, entry), new Set(visible.keys()), context)
      : unavailable(context);
  }
  const needle = query?.toLowerCase() ?? "";
  const types = await Promise.all(
    [...visible]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(async ([id, entry]) => {
        const schema = await readSchema(context, entry);
        return { type: id, title: schema.title ?? schema.menu ?? id, idPrefix: schema.idPrefix };
      }),
  );
  return {
    types: types
      .filter(({ type, title, idPrefix }) =>
        [type, title, idPrefix].some((value) => value?.toLowerCase().includes(needle)),
      )
      .map(({ type, title }) => ({ type, title })),
  };
}

export const typesOperation: OperationSpec = {
  name: "graph.types",
  description: "List, search by name or ID prefix, or describe enabled entity types and available write examples.",
  locales: { en: { title: "Entity types" }, ru: { title: "Типы сущностей" } },
  permission: "graph.read",
  mode: "read",
  inputSchema: typesSchema,
  validate: (raw) => Object.keys(raw as Input).length <= 1,
  handler: (raw, context) => discover(raw as Input, context),
};
