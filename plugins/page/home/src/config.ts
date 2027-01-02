import { isJsonValue } from "@madarch/contract-object";
import { jsonObject, type JsonObject, type JsonValue } from "@madarch/contract-ui";

export const str = (v: JsonValue | undefined) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
export const num = (v: JsonValue | undefined, d: number) =>
  typeof v === "number" && Number.isFinite(v) && v > 0 ? v : d;
export const strOf = (r: JsonObject, k: string) => str(r[k]) ?? "";
export const smap = (v: JsonValue | undefined): Readonly<Record<string, string>> =>
  Object.fromEntries(
    Object.entries(jsonObject(v) ?? {}).filter((e): e is [string, string] => typeof e[1] === "string"),
  );
const isJsonArray = (value: JsonValue | undefined): value is readonly JsonValue[] => Array.isArray(value);
const strs = (v: JsonValue | undefined) =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
const ok = (r: JsonObject | undefined, keys: readonly string[]) => (r && keys.every((k) => str(r[k])) ? r : undefined);
const readItem = (v: JsonValue) => {
  const row = jsonObject(v);
  const operation = str(row?.operation);
  if (!row || !operation) return undefined;
  const labelKey = str(row.labelKey);
  if (row.kind === "link" && labelKey) return { kind: "link" as const, operation, labelKey, query: smap(row.query) };
  if (row.kind === "list")
    return {
      kind: "list" as const,
      operation,
      input: jsonObject(row.input),
      fallbackInput: jsonObject(row.fallbackInput),
    };
  return undefined;
};
const readSec = (v: JsonValue) => {
  const s = ok(jsonObject(v), ["key", "labelKey"]);
  return s && isJsonArray(s.items)
    ? [{ key: strOf(s, "key"), labelKey: strOf(s, "labelKey"), items: s.items.flatMap((i) => readItem(i) ?? []) }]
    : [];
};
export function parseHomeConfig(raw: object | undefined) {
  const r = jsonObject(isJsonValue(raw) ? raw : undefined) ?? {};
  const proj = jsonObject(r.projection) ?? {};
  return {
    template: ok(jsonObject(r.template), ["operation", "titleField"]),
    ws: ok(jsonObject(r.workspace), ["operation", "titleField", "select"]),
    rev: ok(jsonObject(r.revision), ["operation", "titleField", "snapshotField", "branchField"]),
    evn: ok(jsonObject(r.events), ["operation"]),
    ev: ok(jsonObject(r.evidence), ["operation", "section", "sectionField", "textField"]),
    titleFields: strs(proj.titleFields),
    summaryFields: strs(proj.summaryFields),
    dateField: str(proj.dateField),
    displayLimit: num(r.displayLimit, 5),
    sections: isJsonArray(r.sections) ? r.sections.flatMap(readSec) : [],
  };
}
export type HomeConfig = ReturnType<typeof parseHomeConfig>;
export type HomeSectionConfig = HomeConfig["sections"][number];
export type ListItem = Extract<HomeSectionConfig["items"][number], { readonly kind: "list" }>;
