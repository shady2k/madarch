import { sourceLanguage } from "./digest.ts";
import { extractProtectedTextTokens } from "./field-guard.ts";
import type { AppliedFields, FieldPlan } from "./graph-commit.ts";
import type {
  EntityTextRecord,
  Glossary,
  LocaleTag,
  TranslateRecordInput,
  TranslateRecordOutcome,
} from "./types.ts";

export function buildProtectedTokens(glossary: Glossary, items: Readonly<Record<string, string>>): readonly string[] {
  const tokens = new Set<string>(glossary.protectedTerms());
  for (const text of Object.values(items)) {
    for (const token of extractProtectedTextTokens(text)) tokens.add(token);
  }
  return [...tokens];
}

export function buildAiRequest(
  glossary: Glossary,
  record: EntityTextRecord,
  lang: LocaleTag,
  plan: FieldPlan,
) {
  return {
    sourceLang: sourceLanguage(record.sourceLang),
    targetLang: lang,
    items: plan.items,
    glossary: glossary.formatHints(lang),
    protectedTokens: buildProtectedTokens(glossary, plan.items),
    context: "graph" as const,
  };
}

export function emptyRecordOutcome(
  status: "skipped_ai_disabled" | "not_found" | "up_to_date" | "skipped_language",
  entityId: string,
  lang: LocaleTag,
  plan?: FieldPlan,
): TranslateRecordOutcome {
  return {
    status,
    entityId,
    lang,
    translatedFields: [],
    preservedManualFields: plan?.preservedManualFields ?? [],
    skippedNonTranslatableFields: plan?.skippedNonTranslatableFields ?? [],
    skippedUnchangedFields: plan?.skippedUnchangedFields ?? [],
    rejected: [],
  };
}

export function stopOutcome(
  input: TranslateRecordInput,
  lang: LocaleTag,
  plan: FieldPlan,
  applied: AppliedFields,
  preservedManualFields: readonly string[],
): TranslateRecordOutcome | undefined {
  if (!applied.stop) return undefined;
  const known = applied.stop === "source" || applied.stop === "overlay";
  return {
    status: known ? "conflict" : "unknown",
    entityId: input.entityId,
    lang,
    translatedFields: [],
    preservedManualFields,
    skippedNonTranslatableFields: plan.skippedNonTranslatableFields,
    skippedUnchangedFields: plan.skippedUnchangedFields,
    rejected: applied.rejected,
    ...(known ? { conflict: applied.stop } : {}),
  };
}
