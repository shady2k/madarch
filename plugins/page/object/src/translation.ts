import { defineOperation } from "@madarch/contract-operations";
import { record, type JsonObject, type UiComponentContext } from "@madarch/contract-ui";
import {
  parseOverlay,
  parseSettings,
  readTranslatableFields,
  type FieldTranslationEntry,
  type TranslationStatus,
} from "./translation-codec.ts";

export type { FieldTranslationEntry, TranslationStatus };

export interface ObjectTranslationState {
  readonly status: TranslationStatus;
  readonly contentLanguage: string;
  readonly targetLang?: string;
  readonly overlayRevision: number;
  readonly translatableFields: readonly string[];
  readonly rawEntries: Readonly<Record<string, FieldTranslationEntry>>;
  readonly freshFields: readonly string[];
  readonly staleFields: readonly string[];
}

const NO_TRANSLATION: ObjectTranslationState = {
  status: "none",
  contentLanguage: "",
  overlayRevision: 0,
  translatableFields: [],
  rawEntries: {},
  freshFields: [],
  staleFields: [],
};

function canonicalLocale(tag: string | undefined): string | undefined {
  const trimmed = tag?.trim();
  if (!trimmed) return undefined;
  try {
    return Intl.getCanonicalLocales(trimmed)[0] ?? trimmed;
  } catch {
    return trimmed.toLowerCase();
  }
}

function sameLocale(a: string | undefined, b: string | undefined): boolean {
  const [ca, cb] = [canonicalLocale(a), canonicalLocale(b)];
  return Boolean(ca && cb && ca.toLowerCase() === cb.toLowerCase());
}

export async function sha256Hex(input: string): Promise<string> {
  const buffer = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function isEntryStale(entry: FieldTranslationEntry, source: string, contentLanguage: string): Promise<boolean> {
  if (entry.status === "stale") return true;
  if (entry.sourceLang !== undefined && !sameLocale(entry.sourceLang, contentLanguage)) return true;
  return (await sha256Hex(source)) !== entry.sourceDigest;
}

async function resolveEntries(
  rawEntity: JsonObject,
  entries: Readonly<Record<string, FieldTranslationEntry>>,
  contentLanguage: string,
  translatableFields: readonly string[],
) {
  const display = { ...rawEntity };
  const [freshFields, staleFields]: [string[], string[]] = [[], []];
  const allowAll = translatableFields.length === 0;
  for (const [field, entry] of Object.entries(entries)) {
    const source = rawEntity[field];
    if (typeof source !== "string" || (!allowAll && !translatableFields.includes(field))) continue;
    if (await isEntryStale(entry, source, contentLanguage)) staleFields.push(field);
    else {
      display[field] = entry.value;
      freshFields.push(field);
    }
  }
  return { display, freshFields, staleFields };
}

const settingsOperation = defineOperation<Record<never, never>, ReturnType<typeof parseSettings>>(
  "workspace.translation-settings",
  (raw) => parseSettings(record(raw)),
);

const readTranslation = (prefix: string, locale: string) =>
  defineOperation<{ id: string; locale: string }, ReturnType<typeof parseOverlay>>(
    `${prefix}.translation.read`,
    (raw) => parseOverlay(record(raw), locale),
  );

const hasOps = (ctx: UiComponentContext, readName: string): boolean =>
  ctx.operations.some((op) => op.name === settingsOperation.name) && ctx.operations.some((op) => op.name === readName);

function resolvedStatus(fresh: readonly string[], stale: readonly string[]): TranslationStatus {
  if (stale.length > 0) return "stale";
  return fresh.length > 0 ? "fresh" : "missing";
}

function emptyState(
  status: TranslationStatus,
  contentLanguage: string,
  targetLang: string,
  translatableFields: readonly string[],
): ObjectTranslationState {
  return { ...NO_TRANSLATION, status, contentLanguage, targetLang, translatableFields };
}

async function loadOverlayState(
  context: UiComponentContext,
  operation: ReturnType<typeof readTranslation>,
  refId: string,
  rawEntity: JsonObject,
  cfg: { contentLanguage: string; targetLang: string; translatableFields: readonly string[] },
  signal: AbortSignal,
) {
  const overlay = await operation.call(context, { id: refId, locale: cfg.targetLang }, signal).catch(() => undefined);
  if (!overlay || !Object.keys(overlay.entries).length)
    return {
      translation: emptyState("missing", cfg.contentLanguage, cfg.targetLang, cfg.translatableFields),
      displayEntity: rawEntity,
    };
  const r = await resolveEntries(rawEntity, overlay.entries, cfg.contentLanguage, cfg.translatableFields);
  return {
    displayEntity: r.display,
    translation: {
      status: resolvedStatus(r.freshFields, r.staleFields),
      ...cfg,
      overlayRevision: overlay.revision,
      rawEntries: overlay.entries,
      freshFields: r.freshFields,
      staleFields: r.staleFields,
    },
  };
}

export async function loadObjectTranslation(
  context: UiComponentContext,
  prefix: string,
  refId: string,
  rawEntity: JsonObject,
  rawSchema: JsonObject,
  readingLang: string | undefined,
  signal: AbortSignal,
): Promise<{
  readonly translation: ObjectTranslationState;
  readonly displayEntity: JsonObject;
}> {
  const targetLang = canonicalLocale(readingLang);
  const translatableFields = readTranslatableFields(rawSchema);
  const none = { translation: NO_TRANSLATION, displayEntity: rawEntity };
  if (!targetLang) return none;
  const operation = readTranslation(prefix, targetLang);
  if (!hasOps(context, operation.name)) return none;
  const settings = await settingsOperation.call(context, {}, signal).catch(() => undefined);
  if (!settings) return none;
  const { contentLanguage, translationLanguages } = settings;
  if (sameLocale(targetLang, contentLanguage))
    return { translation: { ...NO_TRANSLATION, contentLanguage, translatableFields }, displayEntity: rawEntity };
  if (!translationLanguages.some((tag) => sameLocale(tag, targetLang)))
    return {
      translation: emptyState("disabled", contentLanguage, targetLang, translatableFields),
      displayEntity: rawEntity,
    };
  return loadOverlayState(
    context,
    operation,
    refId,
    rawEntity,
    { contentLanguage, targetLang, translatableFields },
    signal,
  );
}
