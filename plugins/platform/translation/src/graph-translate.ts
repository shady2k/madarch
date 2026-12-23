import { AiError } from "@madarch/contract-ai";
import type { GraphCallContext } from "./call.ts";
import { canonicalizeLocale, sha256Hex, sourceLanguage } from "./digest.ts";
import { extractProtectedTextTokens, isTranslatableField } from "./field-guard.ts";
import { commitTranslatedFields, type AppliedFields, type FieldPlan } from "./graph-commit.ts";
import { requireGraphPort } from "./graph-state.ts";
import type {
  EntityTextRecord,
  EntityTranslationRecord,
  FieldTranslation,
  Glossary,
  GraphTranslationPort,
  LocaleTag,
  TranslateRecordInput,
  TranslateRecordOutcome,
  TranslationAiPort,
} from "./types.ts";

interface GraphTranslateDeps {
  readonly ai: TranslationAiPort;
  readonly glossary: Glossary;
  readonly graph?: GraphTranslationPort;
  readonly now: () => string;
}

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

async function planRecordFields(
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

function buildProtectedTokens(glossary: Glossary, items: Readonly<Record<string, string>>): readonly string[] {
  const tokens = new Set<string>(glossary.protectedTerms());
  for (const text of Object.values(items)) {
    for (const token of extractProtectedTextTokens(text)) tokens.add(token);
  }
  return [...tokens];
}

function emptyRecordOutcome(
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

function buildAiRequest(deps: GraphTranslateDeps, record: EntityTextRecord, lang: LocaleTag, plan: FieldPlan) {
  return {
    sourceLang: sourceLanguage(record.sourceLang),
    targetLang: lang,
    items: plan.items,
    glossary: deps.glossary.formatHints(lang),
    protectedTokens: buildProtectedTokens(deps.glossary, plan.items),
    context: "graph" as const,
  };
}

function languageAllowed(record: EntityTextRecord, lang: LocaleTag): boolean {
  if (lang === sourceLanguage(record.sourceLang)) return false;
  const configured = record.translationLanguages;
  return configured === undefined || configured.some((tag) => canonicalizeLocale(tag) === lang);
}
function stopOutcome(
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
export async function translateEntityRecord(
  deps: GraphTranslateDeps,
  input: TranslateRecordInput,
  signal?: AbortSignal,
  context?: GraphCallContext,
): Promise<TranslateRecordOutcome> {
  const lang = canonicalizeLocale(input.targetLang);
  if (!contextLanguageAllowed(context, lang)) return emptyRecordOutcome("skipped_language", input.entityId, lang);
  const graph = requireGraphPort(deps);
  const record = await graph.readRecord(input.entityId, context);
  if (!record) return emptyRecordOutcome("not_found", input.entityId, lang);
  if (!languageAllowed(record, lang, context)) return emptyRecordOutcome("skipped_language", input.entityId, lang);
  if (!deps.ai.isEnabled(context?.principal)) return emptyRecordOutcome("skipped_ai_disabled", input.entityId, lang);
  const existing = await graph.readTranslations(input.entityId, lang, context);
  const plan = await planRecordFields(record, existing, input);
  if (Object.keys(plan.items).length === 0) return emptyRecordOutcome("up_to_date", input.entityId, lang, plan);
  abortIfNeeded(signal);
  const translations = await aiTranslate(deps, buildAiRequest(deps, record, lang, plan), signal, context);
  if (!translations) return emptyRecordOutcome("skipped_ai_disabled", input.entityId, lang);
  abortIfNeeded(signal);
  const applied = await commitTranslatedFields({
    glossary: deps.glossary,
    now: deps.now,
    graph,
    record,
    lang,
    plan,
    raw: translations,
    initial: existing,
    force: Boolean(input.force),
    context: { ...context, sourceVersion: record.sourceVersion, signal: signal ?? context?.signal },
  });
  const preserved = [...new Set([...plan.preservedManualFields, ...applied.preservedManualFields])];
  const stopped = stopOutcome(input, lang, plan, applied, preserved);
  if (stopped) return stopped;
  return {
    status: "translated",
    entityId: input.entityId,
    lang,
    translatedFields: applied.translatedFields,
    preservedManualFields: preserved,
    skippedNonTranslatableFields: plan.skippedNonTranslatableFields,
    skippedUnchangedFields: plan.skippedUnchangedFields,
    rejected: applied.rejected,
  };
}
