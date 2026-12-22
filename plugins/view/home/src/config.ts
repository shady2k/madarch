import { record } from "@madarch/contract-ui";

export type Row = Readonly<Record<string, unknown>>;
export const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const num = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : d);
const strs = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const smap = (v: unknown): Readonly<Record<string, string>> =>
  Object.fromEntries(Object.entries(record(v) ?? {}).filter((e): e is [string, string] => typeof e[1] === "string"));
const ok = (r: Row | undefined, keys: readonly string[]) => (r && keys.every((k) => str(r[k])) ? r : undefined);
const opOf = (v: unknown) => ok(record(v), ["operation", "titleField"]);
const strOf = (r: Row, k: string) => str(r[k]) ?? "";
const readItem = (v: unknown) => {
  const row:
    | {
        readonly kind?: unknown;
        readonly operation?: unknown;
        readonly labelKey?: unknown;
        readonly query?: unknown;
        readonly input?: unknown;
        readonly fallbackInput?: unknown;
      }
    | undefined = record(v);
  const operation = str(row?.operation);
  if (!row || !operation) return undefined;
  const labelKey = str(row.labelKey);
  if (row.kind === "link" && labelKey) return { kind: "link" as const, operation, labelKey, query: smap(row.query) };
  if (row.kind !== "list") return undefined;
  return { kind: "list" as const, operation, input: record(row.input), fallbackInput: record(row.fallbackInput) };
};
const readSec = (v: unknown) => {
  const s = ok(record(v), ["key", "labelKey"]);
  if (!s || !Array.isArray(s.items)) return [];
  return [{ key: strOf(s, "key"), labelKey: strOf(s, "labelKey"), items: s.items.flatMap((i) => readItem(i) ?? []) }];
};
export function parseHomeConfig(raw: unknown) {
  const r = record(raw) ?? {};
  const proj = record(r.projection) ?? {};
  const rev = ok(opOf(r.revision), ["snapshotField", "branchField"]);
  const ev = ok(record(r.evidence), ["operation", "section", "sectionField", "textField"]);
  const ws = ok(opOf(r.workspace), ["select"]);
  const evn = ok(record(r.events), ["operation"]);
  const sections = Array.isArray(r.sections) ? r.sections.flatMap(readSec) : [];
  return {
    template: opOf(r.template),
    ws,
    rev,
    evn,
    ev,
    titleFields: strs(proj.titleFields),
    summaryFields: strs(proj.summaryFields),
    dateField: str(proj.dateField),
    displayLimit: num(r.displayLimit, 5),
    sections,
    num,
    smap,
    strOf,
  };
}
export type HomeConfig = ReturnType<typeof parseHomeConfig>;
export type HomeSectionConfig = HomeConfig["sections"][number];
export type ListItem = Extract<HomeSectionConfig["items"][number], { readonly kind: "list" }>;
