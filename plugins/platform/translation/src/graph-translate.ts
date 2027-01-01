import { AiError } from "@madarch/contract-ai";
import type { GraphCallContext } from "./call.ts";
import { canonicalizeLocale, sourceLanguage } from "./digest.ts";
import { commitTranslatedFields, type AppliedFields, type FieldPlan } from "./graph-commit.ts";
import { buildAiRequest, emptyRecordOutcome, stopOutcome } from "./graph-outcome.ts";
import { planRecordFields } from "./graph-plan.ts";
import { requireGraphPort } from "./graph-state.ts";
import type {
  AiTranslateRequest,
  AiTranslateResult,
  EntityTextRecord,
  EntityTranslationRecord,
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
type Prepared =
  | { readonly outcome: TranslateRecordOutcome }
  | {
      readonly graph: GraphTranslationPort;
      readonly record: EntityTextRecord;
      readonly existing: EntityTranslationRecord | undefined;
      readonly plan: FieldPlan;
    };
const AI_DISABLED = new Set(["ai_disabled", "provider_unavailable"]);

function abortIfNeeded(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  try {
    signal.throwIfAborted();
  } catch (reason) {
    throw reason instanceof Error ? reason : new Error("Aborted");
  }
}

async function aiTranslate(
  deps: GraphTranslateDeps,
  request: AiTranslateRequest,
  signal: AbortSignal | undefined,
  context: GraphCallContext | undefined,
): Promise<AiTranslateResult["translations"] | undefined> {
  try {
    return (await deps.ai.translate(request, signal, context?.principal)).translations;
  } catch (error) {
    if (error instanceof AiError && AI_DISABLED.has(error.code)) return undefined;
    throw error;
  }
}

function contextLanguageAllowed(context: GraphCallContext | undefined, lang: LocaleTag): boolean {
  if (context?.sourceLang && sourceLanguage(context.sourceLang) === lang) return false;
  if (!context?.translationLanguages) return true;
  return context.translationLanguages.some((tag) => canonicalizeLocale(tag) === lang);
}

function languageAllowed(record: EntityTextRecord, lang: LocaleTag, context?: GraphCallContext): boolean {
  if (lang === sourceLanguage(record.sourceLang)) return false;
  const configured = context?.translationLanguages ?? record.translationLanguages;
  if (configured === undefined) return true;
  return configured.some((tag) => canonicalizeLocale(tag) === lang);
}

function matchesVersion(record: EntityTextRecord | undefined, expected?: number): record is EntityTextRecord {
  return record !== undefined && (expected === undefined || record.sourceVersion === expected);
}

async function prepare(
  deps: GraphTranslateDeps,
  input: TranslateRecordInput,
  lang: LocaleTag,
  context?: GraphCallContext,
  signal?: AbortSignal,
): Promise<Prepared> {
  if (!contextLanguageAllowed(context, lang))
    return { outcome: emptyRecordOutcome("skipped_language", input.entityId, lang) };
  const graph = requireGraphPort(deps);
  const record = await graph.readRecord(input.entityId, context);
  if (!matchesVersion(record, context?.sourceVersion))
    return { outcome: emptyRecordOutcome("not_found", input.entityId, lang) };
  if (!languageAllowed(record, lang, context))
    return { outcome: emptyRecordOutcome("skipped_language", input.entityId, lang) };
  if (!deps.ai.isEnabled(context?.principal))
    return { outcome: emptyRecordOutcome("skipped_ai_disabled", input.entityId, lang) };
  const existing = await graph.readTranslations(input.entityId, lang, context);
  const plan = await planRecordFields(record, existing, input);
  if (Object.keys(plan.items).length === 0)
    return { outcome: emptyRecordOutcome("up_to_date", input.entityId, lang, plan) };
  abortIfNeeded(signal);
  return { graph, record, existing, plan };
}

function resultOf(
  input: TranslateRecordInput,
  lang: LocaleTag,
  plan: FieldPlan,
  applied: AppliedFields,
  preserved: readonly string[],
): TranslateRecordOutcome {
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

export async function translateEntityRecord(
  deps: GraphTranslateDeps,
  input: TranslateRecordInput,
  signal?: AbortSignal,
  context?: GraphCallContext,
): Promise<TranslateRecordOutcome> {
  abortIfNeeded(signal);
  const lang = canonicalizeLocale(input.targetLang);
  const prepared = await prepare(deps, input, lang, context, signal);
  if ("outcome" in prepared) return prepared.outcome;
  const { graph, record, existing, plan } = prepared;
  const translations = await aiTranslate(deps, buildAiRequest(deps.glossary, record, lang, plan), signal, context);
  if (!translations) return emptyRecordOutcome("skipped_ai_disabled", input.entityId, lang, plan);
  abortIfNeeded(signal);
  const commitContext: GraphCallContext = {
    ...context,
    sourceVersion: record.sourceVersion,
    ...(signal ? { signal } : context?.signal ? { signal: context.signal } : {}),
  };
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
    context: commitContext,
  });
  const preserved = [...new Set([...plan.preservedManualFields, ...applied.preservedManualFields])];
  return resultOf(input, lang, plan, applied, preserved);
}
