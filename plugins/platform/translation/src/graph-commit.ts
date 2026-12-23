import { canonicalizeLocale } from "./digest.ts";
import type { GraphCallContext } from "./call.ts";
import { sha256Hex, sourceLanguage } from "./digest.ts";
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

export interface AppliedFields {
  readonly fields: Record<string, FieldTranslation>;
  readonly translatedFields: string[];
  readonly preservedManualFields: string[];
  readonly rejected: ValidationIssue[];
  readonly stop?: string;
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
  readonly context?: GraphCallContext;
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
      sourceLang: sourceLanguage(params.record.sourceLang),
    };
    translatedFields.push(field);
  }
  return { fields: merged, translatedFields, preservedManualFields, rejected };
}

interface WriteAttempt {
  readonly applied: boolean;
  readonly reason?: string;
  readonly current?: EntityTranslationRecord;
}
function stopReason(res: WriteAttempt): string | undefined {
  const reason = res.reason ?? "overlay";
  return reason === "overlay" && res.current ? undefined : reason;
}
function snapshotFields(snapshot?: EntityTranslationRecord): Record<string, FieldTranslation> {
  return snapshot ? snapshot.fields : {};
}
function snapshotRevision(snapshot?: EntityTranslationRecord): number {
  return snapshot ? snapshot.revision : 0;
}
export async function commitTranslatedFields(params: CommitParams): Promise<AppliedFields> {
  let snapshot = params.initial;
  for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt += 1) {
    const applied = await applyTranslatedFields(params, snapshotFields(snapshot));
    if (applied.translatedFields.length === 0) return applied;
    const res = await params.graph.writeTranslations(
      {
        entityId: params.record.entityId,
        lang: params.lang,
        fields: applied.fields,
        expectedRevision: snapshotRevision(snapshot),
        ...(params.context?.requestId
          ? { requestId: `${params.context.requestId}:${canonicalizeLocale(params.lang)}` }
          : {}),
      },
      { ...params.context, sourceVersion: params.record.sourceVersion },
    );
    if (res.applied) return applied;
    const reason = stopReason(res);
    if (reason !== undefined) return { ...applied, stop: reason };
    if (!res.current) throw new Error(`Concurrent translation write conflict: ${params.record.entityId}`);
    snapshot = res.current;
  }
  throw new Error(`Concurrent translation write conflict while saving AI translation: ${params.record.entityId}`);
}
