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

const isPositiveInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 1;
const nonNegInt = (v: unknown): number => (typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : 0);
const isStatus = (v: unknown): v is "fresh" | "stale" => v === "fresh" || v === "stale";
const optStr = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

export function readTranslatableFields(rawSchema: Readonly<Record<string, unknown>>): readonly string[] {
  const raw = rawSchema["translatableFields"];
  return Array.isArray(raw) ? raw.filter((v): v is string => typeof v === "string" && v.length > 0) : [];
}

function validEntryFields(obj: Readonly<Record<string, unknown>>):
  | {
      value: string;
      sourceDigest: string;
      sourceVersion: number;
      freshness: "fresh" | "stale";
    }
  | undefined {
  const value = optStr(obj["value"]);
  const sourceDigest = optStr(obj["sourceDigest"]);
  const sourceVersion = obj["sourceVersion"];
  const entryLike = obj as Partial<Record<keyof FieldTranslationEntry, unknown>>;
  const freshness = entryLike.status;
  if (value === undefined || !sourceDigest || !isPositiveInt(sourceVersion) || !isStatus(freshness)) return undefined;
  return { value, sourceDigest, sourceVersion, freshness };
}

export function parseEntry(raw: unknown, fallbackLang: string): FieldTranslationEntry | undefined {
  const obj = record(raw);
  const core = obj ? validEntryFields(obj) : undefined;
  if (!obj || !core) return undefined;
  const sourceLang = optStr(obj["sourceLang"]);
  const entry: FieldTranslationEntry = {
    lang: optStr(obj["lang"]) ?? fallbackLang,
    value: core.value,
    sourceVersion: core.sourceVersion,
    sourceDigest: core.sourceDigest,
    status: core.freshness,
    origin: obj["origin"] === "manual" ? "manual" : "ai",
    updatedAt: optStr(obj["updatedAt"]) ?? "",
    ...(sourceLang ? { sourceLang } : {}),
  };
  return entry;
}

export function parseOverlay(raw: unknown, lang: string) {
  const obj = record(raw);
  const fieldsObj = obj ? record(obj["fields"]) : undefined;
  if (!obj || !fieldsObj) return undefined;
  const revision = nonNegInt(obj["revision"]);
  const entries: Record<string, FieldTranslationEntry> = {};
  for (const [key, val] of Object.entries(fieldsObj)) {
    const parsed = parseEntry(val, lang);
    if (parsed) entries[key] = parsed;
  }
  return { revision, entries };
}

export function parseSettings(raw: unknown) {
  const obj = record(raw);
  const contentLanguage = optStr(obj?.["contentLanguage"])?.trim();
  if (!obj || !contentLanguage) return undefined;
  const list = obj["translationLanguages"];
  const translationLanguages = Array.isArray(list) ? list.filter((v): v is string => typeof v === "string") : [];
  return { contentLanguage, translationLanguages };
}
