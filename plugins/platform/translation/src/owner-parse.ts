import type { GraphRow, GraphValue } from "@madarch/contract-graph";
import { canonicalLocale, isInt, isObj, isStr } from "./owner-codec.ts";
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
function onlyKeys(value: GraphValue | undefined, keys: string, label: string): GraphRow {
  if (!isObj(value)) throw new Error(`Expected ${label} object`);
  const allowed = keys.split(" ");
  const bad = Object.keys(value).find((key) => !allowed.includes(key));
  if (bad !== undefined) throw new Error(`Unexpected ${label} field: ${bad}`);
  return value;
}
function localeOf(value: GraphRow): string | undefined {
  const [a, b] = [value["locale"], value["lang"]];
  if ((a !== undefined && !isStr(a)) || (b !== undefined && !isStr(b))) throw new Error("Invalid locale");
  const locales = [a, b].filter(isStr).map(canonicalLocale);
  if (locales.length === 2 && locales[0] !== locales[1]) throw new Error("Invalid locale");
  return locales[0];
}
export function parseRead(raw: GraphValue | undefined): { id: string; locale?: string } {
  const value = onlyKeys(raw, "id locale lang", "read");
  if (!isStr(value["id"]) || value["id"].startsWith("overlay:")) throw new Error("Invalid id");
  const locale = localeOf(value);
  return locale ? { id: value["id"], locale } : { id: value["id"] };
}
type FieldWithLocale = FieldInput & { readonly lang?: string };
const WRITE_KEYS = "id locale lang requestId expectedSourceVersion expectedOverlayRevision fields";

function requiredField(raw: GraphRow): Omit<FieldInput, "sourceLang"> {
  const { value, sourceVersion, sourceDigest, status } = onlyKeys(
    raw,
    "value sourceVersion sourceDigest status sourceLang lang",
    "translation field",
  );
  if (typeof value !== "string" || !isInt(sourceVersion) || sourceVersion < 1 || !isStr(sourceDigest))
    throw new Error("Invalid translation field");
  if (status !== "fresh" && status !== "stale") throw new Error("Invalid translation status");
  return { value, sourceVersion, sourceDigest, status };
}
function fieldInput(raw: GraphRow): FieldWithLocale {
  const field = requiredField(raw);
  if (!isObj(raw)) throw new Error("Invalid translation field");
  const { sourceLang, lang } = raw;
  if (sourceLang !== undefined && !isStr(sourceLang)) throw new Error("Invalid source locale");
  if (lang !== undefined && !isStr(lang)) throw new Error("Invalid locale");
  return { ...field, ...(sourceLang ? { sourceLang } : {}), ...(lang ? { lang } : {}) };
}

function writeHeaders(raw: GraphRow) {
  const { id, requestId, expectedSourceVersion, expectedOverlayRevision, fields } = onlyKeys(raw, WRITE_KEYS, "write");
  if (!isStr(id) || !isStr(requestId)) throw new Error("Invalid translation request");
  if (!isInt(expectedSourceVersion) || expectedSourceVersion < 1) throw new Error("Invalid expected source version");
  if (!isInt(expectedOverlayRevision) || expectedOverlayRevision < 0)
    throw new Error("Invalid expected overlay revision");
  if (!isObj(fields)) throw new Error("Invalid translation fields");
  return { id, requestId, expectedSourceVersion, expectedOverlayRevision, fields };
}

function writeFieldLocale(field: string, entry: FieldWithLocale, locale: string | undefined): boolean {
  return (
    Boolean(field.trim()) &&
    (entry.lang === undefined || canonicalLocale(entry.lang) === locale) &&
    (entry.sourceLang === undefined || canonicalLocale(entry.sourceLang) === entry.sourceLang)
  );
}

export function validateWrite(raw: GraphValue | undefined): boolean {
  const value = onlyKeys(raw, WRITE_KEYS, "write");
  const locale = localeOf(value);
  if (!locale || (isStr(value["id"]) && value["id"].startsWith("overlay:"))) return false;
  const { fields } = writeHeaders(value);
  return Object.entries(fields).every(
    ([key, entry]) => isObj(entry) && writeFieldLocale(key, fieldInput(entry), locale),
  );
}

export function parseWrite(raw: GraphValue | undefined): WriteInput {
  const value = onlyKeys(raw, WRITE_KEYS, "write");
  const { fields, ...headers } = writeHeaders(value);
  const locale = localeOf(value);
  if (!locale) throw new Error("Invalid locale");
  if (headers.id.startsWith("overlay:")) throw new Error("Invalid translation request");
  return {
    ...headers,
    locale,
    fields: Object.fromEntries(
      Object.entries(fields).map(([key, entry]) => {
        if (!isObj(entry)) throw new Error(`Invalid translation field: ${key}`);
        const { lang, ...field } = fieldInput(entry);
        void lang;
        return [key, field];
      }),
    ),
  };
}
