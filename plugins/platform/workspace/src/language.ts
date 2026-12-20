const DEFAULT_CONTENT_LANGUAGE = "en";

export function normalizeContentLanguage(value: unknown): string {
  if (typeof value !== "string") throw new Error("Invalid contentLanguage");
  const trimmed = value.trim();
  if (!trimmed || /\s/.test(trimmed)) throw new Error("Invalid contentLanguage");
  let canonical: string[];
  try {
    canonical = Intl.getCanonicalLocales(trimmed);
  } catch {
    throw new Error("Invalid contentLanguage");
  }
  const tag = canonical[0];
  if (!tag || canonical.length !== 1) throw new Error("Invalid contentLanguage");
  return tag;
}

export function parseOptionalContentLanguage(value: unknown): string | undefined {
  return value === undefined ? undefined : normalizeContentLanguage(value);
}

export function readContentLanguage(value: unknown): string {
  return value === undefined ? DEFAULT_CONTENT_LANGUAGE : normalizeContentLanguage(value);
}
