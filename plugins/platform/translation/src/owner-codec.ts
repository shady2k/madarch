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
  isStr(e["lang"]) &&
  typeof e["value"] === "string" &&
  isInt(e["sourceVersion"]) &&
  isStr(e["sourceDigest"]);
const validMeta = (e: Record<string, unknown>): boolean =>
  isStatus(e["status"]) && isOrigin(e["origin"]) && isStr(e["updatedAt"]);
export function storedField(field: string, entry: unknown): Stored {
  if (!isObj(entry) || !field.trim() || !validText(entry) || !validMeta(entry))
    throw new Error(`Invalid stored translation: ${field}`);
  return { ...entry };
}
