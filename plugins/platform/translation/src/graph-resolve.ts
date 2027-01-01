import { sha256Hex, sourceLanguage } from "./digest.ts";
import { isTranslatableField } from "./field-guard.ts";
import type { EntityTextRecord, FieldTranslation } from "./types.ts";

async function staleEntry(entry: FieldTranslation, source: string, sourceLang: string) {
  const digest = await sha256Hex(source);
  const stale =
    entry.status === "stale" ||
    (entry.sourceLang !== undefined && sourceLanguage(entry.sourceLang) !== sourceLang) ||
    entry.sourceDigest !== digest;
  return { entry: stale ? { ...entry, status: "stale" as const } : entry, stale };
}

const usableField = (record: EntityTextRecord, field: string): string | undefined => {
  const original = record.fields[field];
  if (!Object.hasOwn(record.fields, field) || typeof original !== "string") return undefined;
  return isTranslatableField(field, original, record.translatableFields) ? original : undefined;
};

export async function resolveFields(record: EntityTextRecord, entries: Readonly<Record<string, FieldTranslation>>) {
  const sourceLang = sourceLanguage(record.sourceLang);
  const translations: Record<string, FieldTranslation> = {};
  const fields: { -readonly [K in keyof EntityTextRecord["fields"]]: EntityTextRecord["fields"][K] } = {
    ...record.fields,
  };
  const staleFields: string[] = [];
  for (const [field, entry] of Object.entries(entries)) {
    const original = usableField(record, field);
    if (original === undefined) continue;
    const resolved = await staleEntry(entry, original, sourceLang);
    translations[field] = resolved.entry;
    if (resolved.stale) staleFields.push(field);
    else fields[field] = entry.value;
  }
  return { translations, fields, staleFields };
}
