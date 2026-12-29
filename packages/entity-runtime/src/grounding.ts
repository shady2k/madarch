export type GroundableBlockKind = "field" | "step-list" | "text-list";

export interface GroundableBlockRule {
  readonly field: string;
  readonly kind: GroundableBlockKind;
  readonly required?: true;
}

export interface GroundedRelationRule {
  readonly relation: string;
  readonly targets: readonly string[];
  readonly count: number;
  readonly minCount?: true;
  readonly incoming?: true;
  readonly parent?: true;
  readonly requirePublished?: true;
  readonly requiredFor: readonly ("active" | "fill")[];
}

export interface GroundingPolicy {
  readonly blocks: readonly GroundableBlockRule[];
  readonly referenceFields?: readonly string[];
  readonly requiredReferenceFields?: readonly string[];
  readonly allowedReferenceTargets?: Readonly<Record<string, readonly string[]>>;
  readonly requiredRelations?: readonly GroundedRelationRule[];
  readonly strictAutomationDraft?: true;
  readonly supportsNeedsReview?: true;
}

type GroundableSchema = {
  readonly fields: Readonly<Record<string, { readonly type?: string; readonly values?: readonly string[] }>>;
  readonly grounding?: GroundingPolicy;
};

function assertDeclaredFields(fields: GroundableSchema["fields"], names: readonly string[], label: string): void {
  for (const field of names) {
    if (!Object.hasOwn(fields, field)) throw new Error(`Undeclared ${label}: ${field}`);
  }
}

export function checkGroundingPolicy(s: GroundableSchema): void {
  const g = s.grounding;
  if (!g) return;
  const blockFields = g.blocks.map((block) => block.field);
  if (new Set(blockFields).size !== blockFields.length) throw new Error("Duplicate grounding field");
  assertDeclaredFields(s.fields, blockFields, "grounding field");
  assertDeclaredFields(s.fields, g.referenceFields ?? [], "grounding referenceField");
  assertDeclaredFields(s.fields, g.requiredReferenceFields ?? [], "grounding referenceField");
  assertDeclaredFields(s.fields, Object.keys(g.allowedReferenceTargets ?? {}), "allowedReferenceTargets field");
}

function activeRelationRules(rules: readonly GroundedRelationRule[], active: boolean, fill: boolean) {
  return rules
    .filter((r) => (active && r.requiredFor.includes("active")) || (fill && r.requiredFor.includes("fill")))
    .map(({ relation, targets, count, minCount, incoming, parent, requirePublished }) => ({
      relation,
      targets,
      count,
      ...(minCount ? { minCount: true } : {}),
      ...(incoming ? { incoming: true } : {}),
      ...(parent ? { parent: true } : {}),
      ...(requirePublished ? { requirePublished: true } : {}),
    }));
}

function supportsReviewStatus(schema: GroundableSchema | undefined): boolean {
  if (schema?.grounding?.supportsNeedsReview) return true;
  return Boolean(schema?.fields["status"]?.values?.includes("needs-review"));
}

function optionalPolicyFields(g: GroundingPolicy | undefined, supportsNeedsReview: boolean) {
  return {
    ...(supportsNeedsReview ? { reviewStatusField: "status" } : {}),
    ...(g?.allowedReferenceTargets ? { allowedReferenceTargets: g.allowedReferenceTargets } : {}),
  };
}

const policyLists = (g: GroundingPolicy | undefined) => ({
  groundingBlocks: g?.blocks ?? [],
  referenceFields: g?.referenceFields ?? [],
  requiredReferenceFields: g?.requiredReferenceFields ?? [],
});

export function resolveGroundingPolicy(schema: GroundableSchema | undefined, node: Readonly<Record<string, unknown>>) {
  const g = schema?.grounding;
  const supportsNeedsReview = supportsReviewStatus(schema);
  const relations = activeRelationRules(
    g?.requiredRelations ?? [],
    node["status"] === "active",
    node["fillMode"] !== undefined,
  );
  return {
    ...policyLists(g),
    strictAutomationDraft: g?.strictAutomationDraft === true,
    supportsNeedsReview,
    requiredRelations: relations,
    ...optionalPolicyFields(g, supportsNeedsReview),
  };
}
