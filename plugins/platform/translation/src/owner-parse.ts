import { canonicalLocale, isInt, isObj, isStr } from "./owner-codec.ts";
const DIGEST = /^[a-f0-9]{64}$/;
const READ_KEYS = new Set(["id", "locale", "lang"]);
const WRITE_KEYS = new Set([
  "id",
  "locale",
  "lang",
  "requestId",
  "expectedSourceVersion",
  "expectedOverlayRevision",
  "expectedRevision",
  "fields",
]);
const FIELD_KEYS = new Set(["value", "sourceVersion", "sourceDigest", "status", "sourceLang", "lang"]);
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
function onlyKeys(value: unknown, keys: ReadonlySet<string>, label: string): Record<string, unknown> {
  if (!isObj(value)) throw new Error(`Expected ${label} object`);
  const bad = Object.keys(value).find((key) => !keys.has(key));
  if (bad !== undefined) throw new Error(`Unexpected ${label} field: ${bad}`);
  return value;
}
function localeOf(value: Record<string, unknown>): string | undefined {
  const [a, b] = [value["locale"], value["lang"]];
  if (a !== undefined && !isStr(a)) throw new Error("Invalid locale");
  if (b !== undefined && !isStr(b)) throw new Error("Invalid lang");
  const locales = [a, b].filter(isStr).map(canonicalLocale);
  if (locales.length === 0) return undefined;
  if (locales.length === 2 && locales[0] !== locales[1]) throw new Error("Invalid locale");
  return locales[0];
}
export function parseRead(raw: unknown): { id: string; locale?: string } {
  const value = onlyKeys(raw, READ_KEYS, "read");
  if (!isStr(value["id"]) || value["id"].startsWith("overlay:")) throw new Error("Invalid id");
  const locale = localeOf(value);
  return { id: value["id"], ...(locale ? { locale } : {}) };
}
function checkFieldLang(value: unknown, locale: string): void {
  if (value === undefined) return;
  if (!isStr(value) || canonicalLocale(value) !== locale) throw new Error("Invalid translation field lang");
}
function fieldSourceLang(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (!isStr(value) || canonicalLocale(value) !== value) throw new Error("Invalid sourceLang");
  return value;
}
function fieldVersion(value: unknown): number {
  if (!isInt(value) || value < 1) throw new Error("Invalid sourceVersion");
  return value;
}
function fieldDigest(value: unknown): string {
  if (!isStr(value) || !DIGEST.test(value)) throw new Error("Invalid sourceDigest");
  return value;
}
function fieldStatus(value: unknown): "fresh" | "stale" {
  if (value !== "fresh" && value !== "stale") throw new Error("Invalid status");
  return value;
}
function fieldOf(field: string, raw: unknown, locale: string): FieldInput {
  const value = onlyKeys(raw, FIELD_KEYS, "field");
  if (typeof value["value"] !== "string" || !field.trim()) throw new Error(`Invalid translation field: ${field}`);
  checkFieldLang(value["lang"], locale);
  const sourceLang = fieldSourceLang(value["sourceLang"]);
  return {
    value: value["value"],
    sourceVersion: fieldVersion(value["sourceVersion"]),
    sourceDigest: fieldDigest(value["sourceDigest"]),
    status: fieldStatus(value["status"]),
    ...(sourceLang ? { sourceLang } : {}),
  };
}
function numberField(value: Record<string, unknown>, keys: readonly string[], min: number, label: string): number {
  const picked = keys.map((key) => value[key]).filter((entry) => entry !== undefined);
  if (picked.length === 0 || !picked.every((entry) => entry === picked[0]) || !isInt(picked[0]) || picked[0] < min)
    throw new Error(`Invalid ${label}`);
  return picked[0];
}
export function parseWrite(raw: unknown): WriteInput {
  const value = onlyKeys(raw, WRITE_KEYS, "write");
  if (!isStr(value["id"]) || value["id"].startsWith("overlay:")) throw new Error("Invalid id");
  const locale = localeOf(value);
  if (!locale) throw new Error("Invalid locale");
  if (!isStr(value["requestId"]) || !isObj(value["fields"])) throw new Error("Invalid request");
  const fields = Object.fromEntries(
    Object.entries(value["fields"]).map(([key, entry]) => [key, fieldOf(key, entry, locale)]),
  );
  return {
    id: value["id"],
    locale,
    requestId: value["requestId"],
    expectedSourceVersion: numberField(value, ["expectedSourceVersion"], 1, "sourceVersion"),
    expectedOverlayRevision: numberField(
      value,
      ["expectedOverlayRevision", "expectedRevision"],
      0,
      "expectedOverlayRevision",
    ),
    fields,
  };
}
