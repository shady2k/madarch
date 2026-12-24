import { canonicalLocale, isObj, isStr } from "./owner-codec.ts";
export type FieldInput = {
  readonly value: string;
  readonly sourceVersion: number;
  readonly sourceDigest: string;
  readonly status: "fresh" | "stale";
  readonly sourceLang?: string;
};
export type WriteInput = {
  readonly id: string;
  readonly locale: string;
  readonly requestId: string;
  readonly expectedSourceVersion: number;
  readonly expectedOverlayRevision: number;
  readonly fields: Readonly<Record<string, FieldInput>>;
};
function onlyKeys(value: unknown, keys: string, label: string): Record<string, unknown> {
  if (!isObj(value)) throw new Error(`Expected ${label} object`);
  const allowed = keys.split(" ");
  const bad = Object.keys(value).find((key) => !allowed.includes(key));
  if (bad !== undefined) throw new Error(`Unexpected ${label} field: ${bad}`);
  return value;
}
function localeOf(value: Record<string, unknown>): string | undefined {
  const [a, b] = [value["locale"], value["lang"]];
  if ((a !== undefined && !isStr(a)) || (b !== undefined && !isStr(b))) throw new Error("Invalid locale");
  const locales = [a, b].filter(isStr).map(canonicalLocale);
  if (locales.length === 2 && locales[0] !== locales[1]) throw new Error("Invalid locale");
  return locales[0];
}
export function parseRead(raw: unknown): { id: string; locale?: string } {
  const value = onlyKeys(raw, "id locale lang", "read");
  if (!isStr(value["id"]) || value["id"].startsWith("overlay:")) throw new Error("Invalid id");
  const locale = localeOf(value);
  return locale ? { id: value["id"], locale } : { id: value["id"] };
}
type WriteRaw = Omit<WriteInput, "locale" | "fields"> & {
  locale?: string;
  lang?: string;
  fields: Readonly<Record<string, FieldInput & { lang?: string }>>;
};

export function validateWrite(raw: unknown): boolean {
  const value = raw as WriteRaw;
  const locale = localeOf(value);
  return (
    Boolean(locale) &&
    !value.id.startsWith("overlay:") &&
    Object.entries(value.fields).every(
      ([key, entry]) =>
        key.trim() &&
        (entry.lang === undefined || canonicalLocale(entry.lang) === locale) &&
        (entry.sourceLang === undefined || canonicalLocale(entry.sourceLang) === entry.sourceLang),
    )
  );
}

export function parseWrite(raw: unknown): WriteInput {
  const { id, requestId, expectedSourceVersion, expectedOverlayRevision, fields, locale, lang } = raw as WriteRaw;
  return {
    id,
    requestId,
    expectedSourceVersion,
    expectedOverlayRevision,
    locale: canonicalLocale(locale ?? lang ?? ""),
    fields: Object.fromEntries(
      Object.entries(fields).map(([key, { lang: entryLocale, ...field }]) => {
        void entryLocale;
        return [key, field];
      }),
    ),
  };
}
