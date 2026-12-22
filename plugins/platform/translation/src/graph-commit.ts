import { sha256Hex } from "./digest.ts";
import { validateGraphTranslation } from "./field-guard.ts";
import type {
  EntityTextRecord,
  EntityTranslationRecord,
  FieldTranslation,
  Glossary,
  GraphTranslationPort,
  LocaleTag,
  ValidationIssue,
} from "./types.ts";

const MAX_CAS_ATTEMPTS = 4;

export interface FieldPlan {
  readonly items: Record<string, string>;
  readonly digests: Record<string, string>;
  readonly preservedManualFields: string[];
  readonly skippedNonTranslatableFields: string[];
  readonly skippedUnchangedFields: string[];
}

interface AppliedFields {
  readonly fields: Record<string, FieldTranslation>;
  readonly translatedFields: string[];
  readonly preservedManualFields: string[];
  readonly rejected: ValidationIssue[];
}

interface CommitParams {
  readonly glossary: Glossary;
  readonly now: () => string;
  readonly graph: GraphTranslationPort;
  readonly record: EntityTextRecord;
  readonly lang: LocaleTag;
  readonly plan: FieldPlan;
  readonly raw: Readonly<Record<string, string>>;
  readonly initial: EntityTranslationRecord | undefined;
  readonly force: boolean;
}

function validateCandidate(
  field: string,
  source: string,
  candidate: string | undefined,
  protectedTerms: readonly string[],
): { ok: true; value: string } | { ok: false; issues: readonly ValidationIssue[] } {
  if (typeof candidate !== "string" || candidate.trim().length === 0) {
    return { ok: false, issues: [{ key: field, code: "invalid_entry_shape", detail: "Missing translated text" }] };
  }
  const issues = validateGraphTranslation(field, source, candidate, protectedTerms);
  return issues.length > 0 ? { ok: false, issues } : { ok: true, value: candidate };
}

async function applyTranslatedFields(
  params: CommitParams,
  existing: Readonly<Record<string, FieldTranslation>>,
): Promise<AppliedFields> {
  const merged: Record<string, FieldTranslation> = { ...existing };
  const translatedFields: string[] = [];
  const preservedManualFields: string[] = [];
  const rejected: ValidationIssue[] = [];
  const protectedTerms = params.glossary.protectedTerms();
  const updatedAt = params.now();
  for (const [field, source] of Object.entries(params.plan.items)) {
    if (!params.force && existing[field]?.origin === "manual") {
      preservedManualFields.push(field);
      continue;
    }
    const checked = validateCandidate(field, source, params.raw[field], protectedTerms);
    if (!checked.ok) {
      rejected.push(...checked.issues);
      continue;
    }
    merged[field] = {
      lang: params.lang,
      value: checked.value,
      sourceVersion: params.record.sourceVersion,
      sourceDigest: params.plan.digests[field] ?? (await sha256Hex(source)),
      status: "fresh",
      origin: "ai",
      updatedAt,
    };
    translatedFields.push(field);
  }
  return { fields: merged, translatedFields, preservedManualFields, rejected };
}

export async function commitTranslatedFields(params: CommitParams): Promise<AppliedFields> {
  let snapshot = params.initial;
  for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt += 1) {
    const applied = await applyTranslatedFields(params, snapshot?.fields ?? {});
    if (applied.translatedFields.length === 0) return applied;
    const res = await params.graph.writeTranslations({
      entityId: params.record.entityId,
      lang: params.lang,
      fields: applied.fields,
      expectedRevision: snapshot?.revision ?? 0,
    });
    if (res.applied) return applied;
    snapshot = res.current;
  }
  throw new Error(`Concurrent translation write conflict while saving AI translation: ${params.record.entityId}`);
}
