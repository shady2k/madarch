import { canonicalLocale, isInt, isObj, isStr } from "./owner-codec.ts";
const DIGEST = /^[a-f0-9]{64}$/;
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
function req<T>(value: unknown, ok: (v: unknown) => v is T, msg: string): T {
  if (!ok(value)) throw new Error(msg);
  return value;
}
const isStatus = (v: unknown): v is "fresh" | "stale" => v === "fresh" || v === "stale";
function fieldSourceLang(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (!isStr(value) || canonicalLocale(value) !== value) throw new Error("Invalid sourceLang");
  return value;
}
function fieldOf(field: string, raw: unknown, locale: string): FieldInput {
  const value = onlyKeys(raw, "value sourceVersion sourceDigest status sourceLang lang", "field");
  if (typeof value["value"] !== "string" || !field.trim()) throw new Error(`Invalid translation field: ${field}`);
  const lang = value["lang"];
  if (lang !== undefined && (!isStr(lang) || canonicalLocale(lang) !== locale))
    throw new Error("Invalid translation field lang");
  const sourceLang = fieldSourceLang(value["sourceLang"]);
  return {
    value: value["value"],
    sourceVersion: req(value["sourceVersion"], (v): v is number => isInt(v) && v >= 1, "Invalid sourceVersion"),
    sourceDigest: req(value["sourceDigest"], (v): v is string => isStr(v) && DIGEST.test(v), "Invalid sourceDigest"),
    status: req(value["status"], isStatus, "Invalid status"),
    ...(sourceLang ? { sourceLang } : {}),
  };
}
function numberField(value: Record<string, unknown>, key: string, min: number, label: string): number {
  const picked = value[key];
  if (!isInt(picked) || picked < min) throw new Error(`Invalid ${label}`);
  return picked;
}
export function parseWrite(raw: unknown): WriteInput {
  const value = onlyKeys(raw, "id locale lang requestId expectedSourceVersion expectedOverlayRevision fields", "write");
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
    expectedSourceVersion: numberField(value, "expectedSourceVersion", 1, "sourceVersion"),
    expectedOverlayRevision: numberField(value, "expectedOverlayRevision", 0, "expectedOverlayRevision"),
    fields,
  };
}
