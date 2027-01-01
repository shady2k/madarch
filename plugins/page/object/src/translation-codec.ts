import { record } from "@madarch/contract-ui";

export type TranslationStatus = "none" | "disabled" | "missing" | "stale" | "fresh";

export interface FieldTranslationEntry {
  readonly lang: string;
  readonly value: string;
  readonly sourceVersion: number;
  readonly sourceDigest: string;
  readonly status: "fresh" | "stale";
  readonly origin: "ai" | "manual";
  readonly updatedAt: string;
  readonly sourceLang?: string;
}

export function readTranslatableFields(rawSchema: object): readonly string[] {
  const raw = record(rawSchema)?.translatableFields;
  return Array.isArray(raw) ? raw.filter((v): v is string => typeof v === "string" && v.length > 0) : [];
}

function readFreshness(row: object): FieldTranslationEntry["status"] | undefined {
  const status = record(row)?.status;
  return status === "fresh" || status === "stale" ? status : undefined;
}

const isPositiveInt = (value: number): boolean => Number.isInteger(value) && value >= 1;

function validEntryFields(row: object) {
  const { value, sourceDigest, sourceVersion } = record(row) ?? {};
  const status = readFreshness(row);
  if (typeof value !== "string" || typeof sourceDigest !== "string" || !sourceDigest) return undefined;
  if (typeof sourceVersion !== "number" || !isPositiveInt(sourceVersion)) return undefined;
  if (!status) return undefined;
  return { value, sourceDigest, sourceVersion, freshness: status } as const;
}

function parseEntry(obj: object, fallbackLang: string): FieldTranslationEntry | undefined {
  const core = validEntryFields(obj);
  if (!core) return undefined;
  const { lang, sourceLang, origin, updatedAt } = record(obj) ?? {};
  const entry: FieldTranslationEntry = {
    lang: typeof lang === "string" ? lang : fallbackLang,
    value: core.value,
    sourceVersion: core.sourceVersion,
    sourceDigest: core.sourceDigest,
    status: core.freshness,
    origin: origin === "manual" ? "manual" : "ai",
    updatedAt: typeof updatedAt === "string" ? updatedAt : "",
    ...(typeof sourceLang === "string" && sourceLang ? { sourceLang } : {}),
  };
  return entry;
}

function overlayRevision(obj: object): number {
  const revision = record(obj)?.revision;
  return typeof revision === "number" && Number.isInteger(revision) && revision >= 0 ? revision : 0;
}

export function parseOverlay(raw: object | undefined, lang: string) {
  const obj = record(raw);
  const fieldsObj = obj ? record(obj["fields"]) : undefined;
  if (!obj || !fieldsObj) return undefined;
  const revision = overlayRevision(obj);
  const entries: Record<string, FieldTranslationEntry> = {};
  for (const [key, val] of Object.entries(fieldsObj)) {
    const row = record(val);
    const parsed = row && parseEntry(row, lang);
    if (parsed) entries[key] = parsed;
  }
  return { revision, entries };
}

export function parseSettings(raw: object | undefined) {
  const obj = record(raw);
  const language = obj?.contentLanguage;
  const contentLanguage = typeof language === "string" ? language.trim() : undefined;
  if (!obj || !contentLanguage) return undefined;
  const list = obj["translationLanguages"];
  const translationLanguages = Array.isArray(list) ? list.filter((v): v is string => typeof v === "string") : [];
  return { contentLanguage, translationLanguages };
}
