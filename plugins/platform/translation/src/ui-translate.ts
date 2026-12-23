import { canonicalizeLocale } from "./digest.ts";
import type {
  Glossary,
  LocaleTag,
  TranslateUiInput,
  TranslateUiOutcome,
  TranslationAiPort,
  UiCatalogEntry,
  UiOverlay,
  UiOverlayPort,
  UiPluralForms,
  ValidationIssue,
} from "./types.ts";
import { isPluralEntry, requiredPluralCategories, validateUiEntry } from "./validate.ts";

const PLURAL_SEP = "::plural::";

interface UiTranslateDeps {
  readonly ai: TranslationAiPort;
  readonly glossary: Glossary;
  readonly uiOverlay?: UiOverlayPort;
  readonly now: () => string;
}

function sourcePluralText(entry: UiPluralForms, category: Intl.LDMLPluralRule): string {
  const direct = entry[category];
  if (typeof direct === "string") return direct;
  if (typeof entry.other === "string") return entry.other;
  for (const value of Object.values(entry)) {
    if (typeof value === "string") return value;
  }
  return "";
}

function buildRequestItems(
  catalog: Readonly<Record<string, UiCatalogEntry>>,
  keys: readonly string[],
  categories: readonly Intl.LDMLPluralRule[],
): Record<string, string> {
  const items: Record<string, string> = {};
  for (const key of keys) {
    const entry = catalog[key];
    if (entry === undefined) continue;
    if (!isPluralEntry(entry)) {
      items[key] = entry;
      continue;
    }
    for (const category of categories) {
      items[`${key}${PLURAL_SEP}${category}`] = sourcePluralText(entry, category);
    }
  }
  return items;
}

function reconstructEntry(
  key: string,
  source: UiCatalogEntry,
  translations: Readonly<Record<string, string>>,
  categories: readonly Intl.LDMLPluralRule[],
): UiCatalogEntry | undefined {
  if (!isPluralEntry(source)) return translations[key];
  const forms: Partial<Record<Intl.LDMLPluralRule, string>> = {};
  for (const category of categories) {
    const value = translations[`${key}${PLURAL_SEP}${category}`];
    if (value !== undefined) forms[category] = value;
  }
  return forms;
}

function selectTargetKeys(
  input: TranslateUiInput,
  existing: UiOverlay | undefined,
): { pending: string[]; skipped: string[] } {
  const requested = input.keys ?? Object.keys(input.catalog);
  const pending: string[] = [];
  const skipped: string[] = [];
  for (const key of requested) {
    if (!Object.hasOwn(input.catalog, key)) continue;
    if (!input.force && existing && Object.hasOwn(existing.messages, key)) skipped.push(key);
    else pending.push(key);
  }
  return { pending, skipped };
}

function mergeValidatedEntries(
  targetLang: LocaleTag,
  pending: readonly string[],
  catalog: Readonly<Record<string, UiCatalogEntry>>,
  rawTranslations: Readonly<Record<string, string>>,
  protectedTerms: readonly string[],
  categories: readonly Intl.LDMLPluralRule[],
): { accepted: Record<string, UiCatalogEntry>; translatedKeys: string[]; rejected: ValidationIssue[] } {
  const accepted: Record<string, UiCatalogEntry> = {};
  const translatedKeys: string[] = [];
  const rejected: ValidationIssue[] = [];
  for (const key of pending) {
    const source = catalog[key];
    if (source === undefined) continue;
    const candidate = reconstructEntry(key, source, rawTranslations, categories);
    const issues = validateUiEntry(targetLang, key, source, candidate, protectedTerms);
    if (issues.length > 0 || candidate === undefined) {
      rejected.push(...issues);
      continue;
    }
    accepted[key] = candidate;
    translatedKeys.push(key);
  }
  return { accepted, translatedKeys, rejected };
}

function emptyUiOutcome(
  status: "skipped_ai_disabled" | "up_to_date",
  lang: LocaleTag,
  skippedKeys: readonly string[],
  existing: UiOverlay | undefined,
): TranslateUiOutcome {
  return {
    status,
    lang,
    translatedKeys: [],
    skippedKeys,
    rejected: [],
    ...(existing ? { overlay: existing } : {}),
  };
}

export async function translateUiCatalog(
  deps: UiTranslateDeps,
  input: TranslateUiInput,
  signal?: AbortSignal,
): Promise<TranslateUiOutcome> {
  const sourceLang = canonicalizeLocale(input.sourceLang);
  const targetLang = canonicalizeLocale(input.targetLang);
  const existing = deps.uiOverlay ? await deps.uiOverlay.readOverlay(targetLang) : undefined;
  if (!deps.ai.isEnabled()) return emptyUiOutcome("skipped_ai_disabled", targetLang, [], existing);
  const { pending, skipped } = selectTargetKeys(input, existing);
  if (pending.length === 0) return emptyUiOutcome("up_to_date", targetLang, skipped, existing);
  const categories = requiredPluralCategories(targetLang);
  const protectedTerms = deps.glossary.protectedTerms();
  const result = await deps.ai.translate(
    {
      sourceLang,
      targetLang,
      items: buildRequestItems(input.catalog, pending, categories),
      glossary: deps.glossary.formatHints(targetLang),
      protectedTokens: protectedTerms,
      context: "ui",
    },
    signal,
  );
  const { accepted, translatedKeys, rejected } = mergeValidatedEntries(
    targetLang,
    pending,
    input.catalog,
    result.translations,
    protectedTerms,
    categories,
  );
  const overlay: UiOverlay = {
    lang: targetLang,
    messages: { ...(existing?.messages ?? {}), ...accepted },
    updatedAt: deps.now(),
  };
  if (deps.uiOverlay && translatedKeys.length > 0) await deps.uiOverlay.writeOverlay(overlay);
  return { status: "translated", lang: targetLang, translatedKeys, skippedKeys: skipped, rejected, overlay };
}

export async function resolveUiMessage(
  overlayPort: UiOverlayPort | undefined,
  lang: LocaleTag,
  key: string,
  fallback: Readonly<Record<string, UiCatalogEntry>>,
): Promise<UiCatalogEntry | undefined> {
  const overlay = overlayPort ? await overlayPort.readOverlay(canonicalizeLocale(lang)) : undefined;
  const fallbackEntry = fallback[key];
  const fromOverlay = overlay?.messages[key];
  const isBlank = typeof fromOverlay === "string" && fromOverlay.trim().length === 0;
  if (isBlank && !(typeof fallbackEntry === "string" && fallbackEntry.trim().length === 0)) return fallbackEntry;
  return fromOverlay !== undefined ? fromOverlay : fallbackEntry;
}
