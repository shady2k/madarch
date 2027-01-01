import type { RecordData } from "./graph.ts";
import type { EntitySchema, RelationRules } from "./schema.ts";

export type GroundableBlockKind = "field" | "step-list" | "text-list";

export interface GroundableBlockRule {
  readonly field: string;
  readonly kind: GroundableBlockKind;
  readonly required?: true;
}

export interface GroundingContextStep {
  readonly relation: string;
  readonly target: string;
  readonly incoming?: true;
}

export interface GroundedRelationRule {
  readonly relation: string;
  readonly targets: readonly string[];
  readonly count: number;
  readonly minCount?: true;
  readonly incoming?: true;
  readonly parent?: true;
  readonly requirePublished?: true;
  readonly targetContext?: Readonly<Record<string, readonly GroundingContextStep[]>>;
  readonly requiredFor: readonly ("active" | "fill")[];
}

export interface PublicationPolicy {
  readonly field?: string;
  readonly values: readonly string[];
  readonly defaultPublished?: true;
}

export interface GroundingPolicy {
  readonly publication?: PublicationPolicy;
  readonly blocks: readonly GroundableBlockRule[];
  readonly referenceFields?: readonly string[];
  readonly requiredReferenceFields?: readonly string[];
  readonly allowedReferenceTargets?: Readonly<Record<string, readonly string[]>>;
  readonly requiredRelations?: readonly GroundedRelationRule[];
  readonly strictAutomationDraft?: true;
  readonly supportsNeedsReview?: true;
}

const UNPUBLISHED_STATUSES = new Set([
  "draft",
  "proposed",
  "needs-review",
  "rejected",
  "retired",
  "superseded",
  "deprecated",
  "inactive",
]);

type PublicationStatus = string | null | false;

function readPublicationStatus(node: RecordData, field: string): PublicationStatus {
  const value = node[field];
  if (value == null) return null;
  return typeof value === "string" ? value : false;
}

function matchesPublication(pub: PublicationPolicy, status: PublicationStatus): boolean {
  if (status === null) return pub.defaultPublished === true;
  return status !== false && pub.values.includes(status);
}

function defaultPublication(schema: GroundableSchema | undefined, status: PublicationStatus): boolean {
  if (schema?.fields && Object.hasOwn(schema.fields, "status")) return status === "active";
  return status === null || (status !== false && !UNPUBLISHED_STATUSES.has(status));
}

export function isEntityPublished(schema: GroundableSchema | undefined, node: RecordData): boolean {
  const pub = schema?.grounding?.publication;
  const status = readPublicationStatus(node, pub?.field ?? "status");
  return pub ? matchesPublication(pub, status) : defaultPublication(schema, status);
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

export const BLOCK_GROUNDING_DEPENDENCY = { relation: "has-statement", target: "statement" } as const;

const HAS_STATEMENT_LABELS = {
  en: {
    "rel-has-statement:forward": "Has statement",
    "rel-has-statement:inverse": "Statement for",
  },
  ru: {
    "rel-has-statement:forward": "Имеет утверждение",
    "rel-has-statement:inverse": "Утверждение для",
  },
} as const;

type RelationOwner = {
  readonly prefix: string;
  readonly relations: RelationRules;
  readonly grounding?: GroundingPolicy;
};

const hasEndpointRule = (endpoints: RelationRules["endpoints"], relation: string) =>
  endpoints !== undefined && Object.hasOwn(endpoints, relation);

export function withGroundingRelation(rule: RelationOwner): RelationRules {
  const { relation, target } = BLOCK_GROUNDING_DEPENDENCY;
  if (!rule.grounding || rule.prefix === target) return rule.relations;
  const hasOut = rule.relations.out.includes(relation);
  const hasEndpoint = hasEndpointRule(rule.relations.endpoints, relation);
  if (hasOut && hasEndpoint) return rule.relations;
  const out = hasOut ? rule.relations.out : [...rule.relations.out, relation];
  return {
    ...rule.relations,
    out,
    ...(hasEndpoint
      ? {}
      : { endpoints: { ...rule.relations.endpoints, [relation]: [[rule.prefix], [target]] as const } }),
  };
}

function mergeHasStatementLabels(locales: EntitySchema["locales"]): EntitySchema["locales"] {
  const next: Record<string, Readonly<Record<string, string>>> = { ...(locales ?? {}) };
  for (const lang of ["en", "ru"] as const) {
    const entries: Record<string, string> = { ...(next[lang] ?? {}) };
    for (const [key, fallback] of Object.entries(HAS_STATEMENT_LABELS[lang])) {
      const existing = Object.hasOwn(entries, key) ? entries[key] : undefined;
      if (typeof existing !== "string" || !existing.trim()) entries[key] = fallback;
    }
    next[lang] = entries;
  }
  return next;
}

export function withGroundingDefaults<T extends EntitySchema>(def: T): T {
  if (!def.grounding || def.prefix === BLOCK_GROUNDING_DEPENDENCY.target) return def;
  return {
    ...def,
    relations: withGroundingRelation(def),
    locales: mergeHasStatementLabels(def.locales),
  };
}

export function blockGroundingConflict(prefix: string | undefined, dag: string | undefined): string | undefined {
  if (prefix === BLOCK_GROUNDING_DEPENDENCY.target) return "statement cannot declare grounding.blocks";
  if (dag === "root") return 'grounding.blocks conflicts with dag: "root": blocks depend on statement';
  return undefined;
}

function assertPublicationValues(field: string, values: readonly string[], allowedValues: readonly string[]): void {
  const allowed = new Set(allowedValues);
  const invalid = values.find((value) => !allowed.has(value));
  if (invalid !== undefined) throw new Error(`Invalid publication value "${invalid}" for field "${field}"`);
}

function checkPublicationPolicy(fields: GroundableSchema["fields"], pub: PublicationPolicy | undefined): void {
  if (!pub) return;
  const field = pub.field ?? "status";
  const hasField = Object.hasOwn(fields, field);
  if (!hasField && pub.defaultPublished !== true) throw new Error(`Undeclared publication field: ${field}`);
  const allowedValues = hasField ? fields[field]?.values : undefined;
  if (allowedValues) assertPublicationValues(field, pub.values, allowedValues);
}

export function checkGroundingPolicy(s: GroundableSchema & { readonly prefix?: string; readonly dag?: string }): void {
  const g = s.grounding;
  if (!g) return;
  const conflict = g.blocks.length ? blockGroundingConflict(s.prefix, s.dag) : undefined;
  if (conflict) throw new Error(conflict);
  const blockFields = g.blocks.map((block) => block.field);
  if (new Set(blockFields).size !== blockFields.length) throw new Error("Duplicate grounding field");
  assertDeclaredFields(s.fields, blockFields, "grounding field");
  assertDeclaredFields(s.fields, g.referenceFields ?? [], "grounding referenceField");
  assertDeclaredFields(s.fields, g.requiredReferenceFields ?? [], "grounding referenceField");
  assertDeclaredFields(s.fields, Object.keys(g.allowedReferenceTargets ?? {}), "allowedReferenceTargets field");
  checkPublicationPolicy(s.fields, g.publication);
}

function activeRelationRules(rules: readonly GroundedRelationRule[], active: boolean, fill: boolean) {
  return rules
    .filter((r) => (active && r.requiredFor.includes("active")) || (fill && r.requiredFor.includes("fill")))
    .map(({ relation, targets, count, minCount, incoming, parent, requirePublished, targetContext }) => ({
      relation,
      targets,
      count,
      ...(minCount ? { minCount: true } : {}),
      ...(incoming ? { incoming: true } : {}),
      ...(parent ? { parent: true } : {}),
      ...(requirePublished ? { requirePublished: true } : {}),
      ...(targetContext ? { targetContext } : {}),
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

export function resolveGroundingPolicy(schema: GroundableSchema | undefined, node: RecordData) {
  const g = schema?.grounding;
  const supportsNeedsReview = supportsReviewStatus(schema);
  const published = isEntityPublished(schema, node);
  const relations = activeRelationRules(g?.requiredRelations ?? [], published, node["fillMode"] !== undefined);
  return {
    ...policyLists(g),
    published,
    strictAutomationDraft: g?.strictAutomationDraft === true,
    supportsNeedsReview,
    requiredRelations: relations,
    ...optionalPolicyFields(g, supportsNeedsReview),
  };
}
