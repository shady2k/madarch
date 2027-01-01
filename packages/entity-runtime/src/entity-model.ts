import type { RegisteredEntityDefinition } from "./index.ts";
import { BLOCK_GROUNDING_DEPENDENCY, checkGroundingPolicy } from "./grounding.ts";
import { describeDependencies } from "./schema.ts";

export function groundingSchema({ fields, grounding, statuses }: RegisteredEntityDefinition) {
  const legacy = (value: typeof fields): value is readonly string[] => Array.isArray(value);
  return {
    fields: legacy(fields)
      ? Object.fromEntries(fields.map((field) => [field, field === "status" && statuses ? { values: statuses } : {}]))
      : fields,
    ...(grounding && { grounding }),
  };
}

function targets(definition: RegisteredEntityDefinition) {
  const { keyEdge, grounding } = definition;
  return new Set([
    ...describeDependencies(definition).dependencies.flatMap(({ targets }) => targets),
    ...(keyEdge ? [keyEdge.target] : []),
    ...(grounding?.blocks.length ? [BLOCK_GROUNDING_DEPENDENCY.target] : []),
    ...(grounding?.requiredRelations ?? []).flatMap(({ targets, targetContext }) => [
      ...targets,
      ...Object.values(targetContext ?? {}).flatMap((steps) => steps.map(({ target }) => target)),
    ]),
  ]);
}

function assertReachable(
  publication: import("./grounding.ts").PublicationPolicy | undefined,
  fields: ReturnType<typeof groundingSchema>["fields"],
) {
  if (publication && !publication.defaultPublished) {
    const values = fields[publication.field ?? "status"]?.values;
    if (!publication.values.length || (values && !publication.values.some((value) => values.includes(value)))) {
      throw new Error("Published state is unreachable");
    }
  }
}

function checkPublication(definition: RegisteredEntityDefinition) {
  const { grounding, fields } = groundingSchema(definition);
  assertReachable(grounding?.publication, fields);
  checkGroundingPolicy({ fields, ...(grounding && { grounding }), prefix: definition.prefix });
}

function checkDefinition(definition: RegisteredEntityDefinition, report: (message: string) => void) {
  if (definition.grounding && !definition.relations.out.includes(BLOCK_GROUNDING_DEPENDENCY.relation)) {
    report("Schema declares grounding but relations.out is missing has-statement");
  }
  try {
    checkPublication(definition);
  } catch (error) {
    report(error instanceof Error ? error.message : String(error));
  }
}

export function entityModelViolations(definitions: readonly RegisteredEntityDefinition[]) {
  const issues: { prefix: string; message: string }[] = [];
  const indexed = new Map(definitions.map((definition) => [definition.prefix, definition]));
  const path = new Set<string>();
  const visited = new Set<string>();
  function visit(definition: RegisteredEntityDefinition) {
    const { prefix } = definition;
    const report = (message: string) => {
      issues.push({ prefix, message });
    };
    if (path.has(prefix)) {
      report(`Dependency cycle: ${[...path, prefix].join(" -> ")}`);
      return;
    }
    if (visited.has(prefix)) return;
    path.add(prefix);
    checkDefinition(definition, report);
    for (const target of targets(definition)) {
      const next = indexed.get(target);
      if (!next) report(`Unknown target: ${target}`);
      else visit(next);
    }
    path.delete(prefix);
    visited.add(prefix);
  }
  definitions.forEach(visit);
  return issues;
}

export function assertEntityModel(definitions: readonly RegisteredEntityDefinition[]) {
  const issues = entityModelViolations(definitions);
  if (issues.length) {
    throw new Error(
      `Invalid entity model:\n${issues.map(({ prefix, message }) => `${prefix}: ${message}`).join("\n")}`,
    );
  }
}
