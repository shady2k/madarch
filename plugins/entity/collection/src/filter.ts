import {
  isJsonValue,
  type JsonValue,
  type QueryFilter,
  type QueryFilterLeaf,
  type QuerySort,
} from "@madarch/contract-object";

export type Row = Readonly<Record<string, JsonValue>>;

const isRec = (v: unknown): v is Readonly<Record<string, unknown>> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const toStr = (v: unknown): string =>
  typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : "";

const isEmptyVal = (v: JsonValue | undefined): boolean =>
  v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0);

const LEAF_MATCHERS: Readonly<
  Record<QueryFilterLeaf["op"], (val: JsonValue | undefined, target: JsonValue | undefined) => boolean>
> = {
  "is-empty": (val) => isEmptyVal(val),
  "not-empty": (val) => !isEmptyVal(val),
  eq: (val, target) => val === target,
  neq: (val, target) => val !== target,
  in: (val, target) => Array.isArray(target) && target.includes(val ?? null),
  contains: (val, target) => toStr(val).toLowerCase().includes(toStr(target).toLowerCase()),
};

function matchLeaf(row: Row, leaf: QueryFilterLeaf): boolean {
  return LEAF_MATCHERS[leaf.op](row[leaf.field], leaf.value);
}

export function matchFilter(row: Row, filter: QueryFilter): boolean {
  if ("items" in filter) {
    return filter.op === "and"
      ? filter.items.every((item) => matchFilter(row, item))
      : filter.items.some((item) => matchFilter(row, item));
  }
  return matchLeaf(row, filter);
}

export function matchSearch(row: Row, needle: string): boolean {
  if (!needle) return true;
  const lower = needle.toLowerCase();
  return Object.values(row).some((v) => toStr(v).toLowerCase().includes(lower));
}

export function compareRows(a: Row, b: Row, sort: QuerySort): number {
  const cmp = toStr(a[sort.field]).localeCompare(toStr(b[sort.field]), undefined, {
    numeric: true,
    sensitivity: "base",
  });
  return sort.direction === "desc" ? -cmp : cmp;
}

export function toJsonRows(raw: unknown): Row[] {
  const list = isRec(raw) && Array.isArray(raw["items"]) ? raw["items"] : Array.isArray(raw) ? raw : [];
  return list.filter(isRec).map((item) => {
    const row: Record<string, JsonValue> = {};
    for (const [k, v] of Object.entries(item)) if (v !== undefined && isJsonValue(v)) row[k] = v;
    return row;
  });
}
