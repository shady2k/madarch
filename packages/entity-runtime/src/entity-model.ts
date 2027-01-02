import type { RegisteredEntityDefinition } from "./index.ts";
import { BLOCK_GROUNDING_DEPENDENCY, checkGroundingPolicy, isEntityPublished } from "./grounding.ts";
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

function checkStructuralGrounding(definition: RegisteredEntityDefinition, report: (message: string) => void) {
  const { structuralGrounding, keyEdge, grounding } = definition;
  if (structuralGrounding && (!keyEdge || keyEdge.optional || grounding?.blocks.length))
    report("Structural grounding requires a mandatory owner and no textual grounding blocks");
}

function checkDefinition(definition: RegisteredEntityDefinition, report: (message: string) => void) {
  if (definition.grounding && !definition.relations.out.includes(BLOCK_GROUNDING_DEPENDENCY.relation)) {
    report("Schema declares grounding but relations.out is missing has-statement");
  }
  checkStructuralGrounding(definition, report);
  try {
    const { grounding, fields } = groundingSchema(definition);
    checkGroundingPolicy({ fields, ...(grounding && { grounding }), prefix: definition.prefix });
  } catch (error) {
    report(error instanceof Error ? error.message : String(error));
  }
}

type Phase = "create" | "fill" | "published";
type Model = ReturnType<typeof lifecycle>;

function publicationValues(policy: ReturnType<typeof groundingSchema>, field: string) {
  return policy.fields[field]?.values ?? policy.grounding?.publication?.values ?? ["active"];
}

function hasPublicationValue(policy: ReturnType<typeof groundingSchema>) {
  const field = policy.grounding?.publication?.field ?? "status";
  const values = publicationValues(policy, field);
  return isEntityPublished(policy, {}) || values.some((value) => isEntityPublished(policy, { [field]: value }));
}

function lifecycle(definition: RegisteredEntityDefinition) {
  const policy = groundingSchema(definition);
  const rules = policy.grounding?.requiredRelations ?? [];
  const canPublish = hasPublicationValue(policy);
  return {
    definition,
    dependencies: describeDependencies(definition).dependencies,
    rules,
    canPublish,
    expectsPublication:
      canPublish ||
      Boolean(policy.grounding?.publication) ||
      rules.some(({ requiredFor }) => requiredFor.includes("active")),
  };
}

const phases = ["create", "fill", "published"] as const;
type Reached = Record<Phase, Set<string>>;

function relationReady(rule: Model["rules"][number], phase: "active" | "fill", reached: Reached): boolean {
  if (!rule.requiredFor.includes(phase) || rule.count < 1) return true;
  const candidates = rule.requirePublished ? reached.published : reached.create;
  return rule.targets.some(
    (target) =>
      candidates.has(target) && (rule.targetContext?.[target] ?? []).every((step) => reached.create.has(step.target)),
  );
}

function phaseReady(model: Model, phase: Phase, reached: Reached): boolean {
  const dependenciesReady = (fillOnly: boolean) =>
    model.dependencies.every(
      ({ targets, requiredForFillOnly }) =>
        requiredForFillOnly !== fillOnly || targets.some((target) => reached.create.has(target)),
    );
  if (phase === "create") return dependenciesReady(false);
  if (!reached.create.has(model.definition.prefix)) return false;
  if (phase === "fill")
    return dependenciesReady(true) && model.rules.every((rule) => relationReady(rule, "fill", reached));
  return model.canPublish && model.rules.every((rule) => relationReady(rule, "active", reached));
}

function advance(model: Model, reached: Reached): boolean {
  let changed = false;
  const { prefix } = model.definition;
  for (const phase of phases) {
    if (reached[phase].has(prefix) || !phaseReady(model, phase, reached)) continue;
    reached[phase].add(prefix);
    changed = true;
  }
  return changed;
}

// Unpublished targets can satisfy plain links, but cannot bootstrap a cycle
// of rules that explicitly require a published target.
function reachability(models: readonly Model[]): Reached {
  const reached: Reached = { create: new Set(), fill: new Set(), published: new Set() };
  let changed: boolean;
  do {
    changed = false;
    for (const model of models) if (advance(model, reached)) changed = true;
  } while (changed);
  return reached;
}

export function entityModelViolations(definitions: readonly RegisteredEntityDefinition[]) {
  const issues: { prefix: string; message: string }[] = [];
  const indexed = new Set(definitions.map(({ prefix }) => prefix));
  const models = definitions.map(lifecycle);
  const reached = reachability(models);
  for (const model of models) {
    const { definition, expectsPublication } = model;
    const { prefix } = definition;
    const report = (message: string) => issues.push({ prefix, message });
    checkDefinition(definition, report);
    for (const target of targets(definition)) {
      if (!indexed.has(target)) report(`Unknown target: ${target}`);
    }
    if (!reached.create.has(prefix)) report("Create state is unreachable (Dependency cycle or unsatisfied identity)");
    else {
      if (!reached.fill.has(prefix)) report("Fill prerequisites are unreachable");
      if (expectsPublication && !reached.published.has(prefix)) report("Published state is unreachable");
    }
  }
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
