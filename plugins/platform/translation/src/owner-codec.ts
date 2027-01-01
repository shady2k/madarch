import type { GraphRow, GraphValue } from "@madarch/contract-graph";
import type { EntityTextRecord, EntityTranslationRecord, FieldTranslation } from "./record-types.ts";
export const isObj = (v: GraphValue | undefined): v is GraphRow =>
  v !== null && typeof v === "object" && !Array.isArray(v);
export const isStr = (v: GraphValue | undefined): v is string => typeof v === "string" && v.trim().length > 0;
export const isInt = (v: GraphValue | undefined): v is number => typeof v === "number" && Number.isSafeInteger(v);
const isOrigin = (v: GraphValue | undefined): v is "ai" | "manual" => v === "ai" || v === "manual";
const isStatus = (v: GraphValue | undefined): v is "fresh" | "stale" => v === "fresh" || v === "stale";
export function canonicalLocale(tag: string): string {
  const trimmed = tag.trim();
  if (!trimmed) throw new Error("Invalid BCP 47 locale tag: empty");
  const canonical = Intl.getCanonicalLocales(trimmed)[0];
  if (!canonical) throw new Error(`Invalid BCP 47 locale tag: ${tag}`);
  return canonical;
}
type StoredText = Pick<FieldTranslation, "lang" | "value" | "sourceVersion" | "sourceDigest">;
type StoredMeta = Pick<FieldTranslation, "status" | "origin" | "updatedAt" | "sourceLang">;

function validText(entry: GraphRow): entry is StoredText {
  return (
    "lang" in entry &&
    isStr(entry.lang) &&
    "value" in entry &&
    typeof entry.value === "string" &&
    "sourceVersion" in entry &&
    isInt(entry.sourceVersion) &&
    "sourceDigest" in entry &&
    isStr(entry.sourceDigest)
  );
}
function validSourceLang(entry: GraphRow): boolean {
  return !("sourceLang" in entry) || entry.sourceLang === undefined || typeof entry.sourceLang === "string";
}
function validMeta(entry: GraphRow): entry is StoredMeta {
  return (
    "status" in entry &&
    isStatus(entry.status) &&
    "origin" in entry &&
    isOrigin(entry.origin) &&
    "updatedAt" in entry &&
    isStr(entry.updatedAt) &&
    validSourceLang(entry)
  );
}
export function storedField(field: string, entry: GraphValue | undefined): FieldTranslation {
  if (!isObj(entry) || !field.trim() || !validText(entry) || !validMeta(entry))
    throw new Error(`Invalid stored translation: ${field}`);
  return { ...entry };
}

export function storedFields(value: GraphRow): Record<string, FieldTranslation> {
  return Object.fromEntries(Object.entries(value).map(([field, entry]) => [field, storedField(field, entry)]));
}

function positiveInt(value: GraphValue | undefined): number {
  if (!isInt(value) || value < 1) throw new Error("Invalid owner source record");
  return value;
}
function revisionOf(value: GraphValue | undefined): number {
  if (!isInt(value) || value < 0) throw new Error("Invalid owner overlay record");
  return value;
}
export function parseSource(raw: GraphValue | undefined, id: string): EntityTextRecord {
  if (!isObj(raw) || raw["entityId"] !== id) throw new Error("Invalid owner source record");
  const sourceVersion = positiveInt(raw["sourceVersion"]);
  if (!isObj(raw["fields"])) throw new Error("Invalid owner source record");
  const list = raw["translatableFields"] ?? [];
  if (!Array.isArray(list) || !list.every(isStr)) throw new Error("Invalid owner source fields");
  return {
    entityId: id,
    sourceLang: "und",
    sourceVersion,
    fields: { ...raw["fields"] },
    translatableFields: [...list],
  };
}

export function parseOverlay(raw: GraphValue | undefined, id: string, lang: string): EntityTranslationRecord {
  if (!isObj(raw) || raw["entityId"] !== id) throw new Error("Invalid owner overlay record");
  const revision = revisionOf(raw["revision"]);
  if (!isObj(raw["fields"])) throw new Error("Invalid owner overlay record");
  const tag = isStr(raw["lang"]) ? raw["lang"] : raw["locale"];
  if (tag !== undefined && tag !== lang) throw new Error("Invalid owner overlay locale");
  return { entityId: id, lang, revision, fields: storedFields(raw["fields"]) };
}

export function overlayFromOutcome(
  raw: GraphValue | undefined,
  id: string,
  lang: string,
): EntityTranslationRecord | undefined {
  if (!isObj(raw) || !isObj(raw["entity"])) return undefined;
  try {
    return parseOverlay({ ...raw["entity"], entityId: id, lang }, id, lang);
  } catch {
    return undefined;
  }
}
