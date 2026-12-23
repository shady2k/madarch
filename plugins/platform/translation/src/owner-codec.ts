import type { EntityTextRecord, EntityTranslationRecord, FieldTranslation } from "./record-types.ts";
export type Stored = Record<string, unknown>;
export const isObj = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);
export const isStr = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
export const isInt = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v);
const isOrigin = (v: unknown): v is "ai" | "manual" => v === "ai" || v === "manual";
const isStatus = (v: unknown): v is "fresh" | "stale" => v === "fresh" || v === "stale";
export function canonicalLocale(tag: string): string {
  const trimmed = tag.trim();
  if (!trimmed) throw new Error("Invalid BCP 47 locale tag: empty");
  const canonical = Intl.getCanonicalLocales(trimmed)[0];
  if (!canonical) throw new Error(`Invalid BCP 47 locale tag: ${tag}`);
  return canonical;
}
const validText = (e: Record<string, unknown>): boolean =>
  isStr(e["lang"]) && typeof e["value"] === "string" && isInt(e["sourceVersion"]) && isStr(e["sourceDigest"]);
const validMeta = (e: Record<string, unknown>): boolean =>
  isStatus(e["status"]) && isOrigin(e["origin"]) && isStr(e["updatedAt"]);
export function storedField(field: string, entry: unknown): Stored {
  if (!isObj(entry) || !field.trim() || !validText(entry) || !validMeta(entry))
    throw new Error(`Invalid stored translation: ${field}`);
  return { ...entry };
}

function fieldMap(value: unknown, label: string): Record<string, FieldTranslation> {
  if (!isObj(value)) throw new Error(label);
  const fields = Object.entries(value).map(([field, entry]) => [field, storedField(field, entry)]);
  return Object.fromEntries(fields) as Record<string, FieldTranslation>;
}

function positiveInt(value: unknown): number {
  if (!isInt(value) || value < 1) throw new Error("Invalid owner source record");
  return value;
}
function revisionOf(value: unknown): number {
  if (!isInt(value) || value < 0) throw new Error("Invalid owner overlay record");
  return value;
}
export function parseSource(raw: unknown, id: string): EntityTextRecord {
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

export function parseOverlay(raw: unknown, id: string, lang: string): EntityTranslationRecord {
  if (!isObj(raw) || raw["entityId"] !== id) throw new Error("Invalid owner overlay record");
  const revision = revisionOf(raw["revision"]);
  if (!isObj(raw["fields"])) throw new Error("Invalid owner overlay record");
  const tag = isStr(raw["lang"]) ? raw["lang"] : raw["locale"];
  if (tag !== undefined && tag !== lang) throw new Error("Invalid owner overlay locale");
  return { entityId: id, lang, revision, fields: fieldMap(raw["fields"], "Invalid owner overlay") };
}

export function overlayFromOutcome(raw: unknown, id: string, lang: string): EntityTranslationRecord | undefined {
  if (!isObj(raw) || !isObj(raw["entity"])) return undefined;
  try {
    return parseOverlay({ ...raw["entity"], entityId: id, lang }, id, lang);
  } catch {
    return undefined;
  }
}
