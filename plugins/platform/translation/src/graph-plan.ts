import { sha256Hex, sourceLanguage } from "./digest.ts";
import { isTranslatableField } from "./field-guard.ts";
import type { FieldPlan } from "./graph-commit.ts";
import type { EntityTextRecord, EntityTranslationRecord, FieldTranslation, TranslateRecordInput } from "./types.ts";

const isFreshUnchanged = (current: FieldTranslation | undefined, digest: string, sourceLang: string): boolean =>
  current?.status === "fresh" && current.sourceDigest === digest && current.sourceLang === sourceLang;

async function classifyField(
  plan: FieldPlan,
  record: EntityTextRecord,
  field: string,
  current: FieldTranslation | undefined,
  input: TranslateRecordInput,
): Promise<void> {
  const value = record.fields[field];
  if (!isTranslatableField(field, value, record.translatableFields, input.fieldPolicy)) {
    plan.skippedNonTranslatableFields.push(field);
    return;
  }
  const digest = await sha256Hex(value);
  if (!input.force && current?.origin === "manual") {
    plan.preservedManualFields.push(field);
    return;
  }
  if (!input.force && isFreshUnchanged(current, digest, sourceLanguage(record.sourceLang))) {
    plan.skippedUnchangedFields.push(field);
    return;
  }
  plan.items[field] = value;
  plan.digests[field] = digest;
}

export async function planRecordFields(
  record: EntityTextRecord,
  existing: EntityTranslationRecord | undefined,
  input: TranslateRecordInput,
): Promise<FieldPlan> {
  const plan: FieldPlan = {
    items: {},
    digests: {},
    preservedManualFields: [],
    skippedNonTranslatableFields: [],
    skippedUnchangedFields: [],
  };
  for (const field of input.fields ?? Object.keys(record.fields)) {
    await classifyField(plan, record, field, existing?.fields[field], input);
  }
  return plan;
}
