import type { OwnerBackend, OwnerOpSpec } from "./owner-record.ts";

export type LocaleTag = string;

export interface GlossaryEntry {
  readonly canonical: string;
  readonly translations: Readonly<Record<string, string>>;
  readonly doNotTranslate?: boolean;
}
export interface GlossaryHint {
  readonly canonical: string;
  readonly target: string;
  readonly locked: boolean;
}
export interface Glossary {
  entries(): readonly GlossaryEntry[];
  lookup(canonical: string, targetLang: LocaleTag): string | undefined;
  upsert(entry: GlossaryEntry): void;
  protectedTerms(): readonly string[];
  formatHints(targetLang: LocaleTag): readonly GlossaryHint[];
}
export interface AiTranslateRequest {
  readonly sourceLang: LocaleTag;
  readonly targetLang: LocaleTag;
  readonly items: Readonly<Record<string, string>>;
  readonly glossary: readonly GlossaryHint[];
  readonly protectedTokens: readonly string[];
  readonly context: "ui" | "graph";
}
export interface AiTranslateResult {
  readonly translations: Readonly<Record<string, string>>;
}
export interface TranslationAiPort {
  isEnabled(): boolean;
  translate(request: AiTranslateRequest, signal?: AbortSignal): Promise<AiTranslateResult>;
}
export type UiPluralForms = Readonly<Partial<Record<Intl.LDMLPluralRule, string>>>;
export type UiCatalogEntry = string | UiPluralForms;
export interface UiOverlay {
  readonly lang: LocaleTag;
  readonly messages: Readonly<Record<string, UiCatalogEntry>>;
  readonly updatedAt: string;
}
export interface UiOverlayPort {
  readOverlay(lang: LocaleTag): Promise<UiOverlay | undefined> | UiOverlay | undefined;
  writeOverlay(overlay: UiOverlay): Promise<void> | void;
}
export interface FieldTranslation {
  readonly lang: LocaleTag;
  readonly value: string;
  readonly sourceVersion: number;
  readonly sourceDigest: string;
  readonly status: "fresh" | "stale";
  readonly origin: "ai" | "manual";
  readonly updatedAt: string;
}
export interface EntityTextRecord {
  readonly entityId: string;
  readonly sourceLang: LocaleTag;
  readonly sourceVersion: number;
  readonly fields: Readonly<Record<string, unknown>>;
  readonly translatableFields?: readonly string[];
}
export interface EntityTranslationRecord {
  readonly entityId: string;
  readonly lang: LocaleTag;
  readonly revision: number;
  readonly fields: Readonly<Record<string, FieldTranslation>>;
}
export interface TranslationWriteInput {
  readonly entityId: string;
  readonly lang: LocaleTag;
  readonly fields: Readonly<Record<string, FieldTranslation>>;
  readonly expectedRevision: number;
}
export type TranslationWriteResult =
  | { readonly applied: true; readonly revision: number }
  | { readonly applied: false; readonly current: EntityTranslationRecord };
export interface GraphTranslationPort {
  readRecord(entityId: string): Promise<EntityTextRecord | undefined> | EntityTextRecord | undefined;
  readTranslations(
    entityId: string,
    lang: LocaleTag,
  ): Promise<EntityTranslationRecord | undefined> | EntityTranslationRecord | undefined;
  writeTranslations(input: TranslationWriteInput): Promise<TranslationWriteResult> | TranslationWriteResult;
}
export interface ValidationIssue {
  readonly key: string;
  readonly code: "placeholder_mismatch" | "missing_plural_form" | "invalid_entry_shape" | "protected_term_distorted";
  readonly detail: string;
}
export interface FieldPolicy {
  readonly translatableFields?: readonly string[];
  readonly skipFields?: readonly string[];
}
export interface TranslateUiInput {
  readonly sourceLang: LocaleTag;
  readonly targetLang: LocaleTag;
  readonly catalog: Readonly<Record<string, UiCatalogEntry>>;
  readonly keys?: readonly string[];
  readonly force?: boolean;
}
export interface TranslateUiOutcome {
  readonly status: "translated" | "skipped_ai_disabled" | "up_to_date";
  readonly lang: LocaleTag;
  readonly translatedKeys: readonly string[];
  readonly skippedKeys: readonly string[];
  readonly rejected: readonly ValidationIssue[];
  readonly overlay?: UiOverlay;
}
export interface TranslateRecordInput {
  readonly entityId: string;
  readonly targetLang: LocaleTag;
  readonly fields?: readonly string[];
  readonly fieldPolicy?: FieldPolicy;
  readonly force?: boolean;
}
export interface TranslateRecordOutcome {
  readonly status: "translated" | "skipped_ai_disabled" | "up_to_date" | "not_found";
  readonly entityId: string;
  readonly lang: LocaleTag;
  readonly translatedFields: readonly string[];
  readonly preservedManualFields: readonly string[];
  readonly skippedNonTranslatableFields: readonly string[];
  readonly skippedUnchangedFields: readonly string[];
  readonly rejected: readonly ValidationIssue[];
}
export interface ManualEditInput {
  readonly entityId: string;
  readonly targetLang: LocaleTag;
  readonly field: string;
  readonly value: string;
  readonly fieldPolicy?: FieldPolicy;
}
export interface MarkStaleOutcome {
  readonly entityId: string;
  readonly markedByLang: Readonly<Record<string, readonly string[]>>;
}
export interface ResolvedRecord {
  readonly entityId: string;
  readonly sourceLang: LocaleTag;
  readonly targetLang: LocaleTag;
  readonly sourceVersion: number;
  readonly fields: Readonly<Record<string, unknown>>;
  readonly translations: Readonly<Record<string, FieldTranslation>>;
  readonly staleFields: readonly string[];
}
export interface TranslationOptions {
  readonly ai: TranslationAiPort;
  readonly uiOverlay?: UiOverlayPort;
  readonly graph?: GraphTranslationPort;
  readonly glossary?: Glossary | readonly GlossaryEntry[];
  readonly now?: () => string;
}
export interface TranslationService {
  readonly glossary: Glossary;
  translateUi(input: TranslateUiInput, signal?: AbortSignal): Promise<TranslateUiOutcome>;
  resolveUiMessage(
    lang: LocaleTag,
    key: string,
    fallback: Readonly<Record<string, UiCatalogEntry>>,
  ): Promise<UiCatalogEntry | undefined>;
  translateRecord(input: TranslateRecordInput, signal?: AbortSignal): Promise<TranslateRecordOutcome>;
  markStale(entityId: string, langs: readonly LocaleTag[]): Promise<MarkStaleOutcome>;
  saveManualEdit(input: ManualEditInput): Promise<FieldTranslation>;
  readRecordForLang(entityId: string, lang: LocaleTag): Promise<ResolvedRecord | undefined>;
  canonicalizeLocale(tag: string): LocaleTag;
  requiredPluralCategories(lang: LocaleTag): readonly Intl.LDMLPluralRule[];
  extractPlaceholders(text: string): readonly string[];
  sha256Hex(input: string): Promise<string>;
  ownerOperations(
    backend: OwnerBackend,
    prefixes: readonly string[],
  ): readonly { readonly owner: string; readonly operations: readonly OwnerOpSpec[] }[];
}
