import {
  isJsonValue,
  parseViewSpec,
  type JsonValue,
  type ObjectRef,
  type QueryFilter,
  type QueryFilterLeaf,
  type QuerySort,
  type RowFieldMeta,
  type ViewSpec,
} from "@madarch/contract-object";
import type { OperationDescriptor } from "@madarch/contract-operations";

export type Data = Readonly<Record<string, unknown>>;
export type Row = Readonly<Record<string, JsonValue>>;

export const isRec = (v: unknown): v is Data => typeof v === "object" && v !== null && !Array.isArray(v);
export const nonEmpty = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);

export const toStr = (v: unknown): string =>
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

export function matchFilter(row: Row, filter: QueryFilter): boolean {
  if (filter.op === "and") return filter.items.every((item) => matchFilter(row, item));
  if (filter.op === "or") return filter.items.some((item) => matchFilter(row, item));
  const leaf: QueryFilterLeaf = filter;
  return LEAF_MATCHERS[leaf.op](row[leaf.field], leaf.value);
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

export function parseRef(raw: unknown): ObjectRef | undefined {
  if (!isRec(raw)) return undefined;
  const [entityKind, id] = [nonEmpty(raw["entityKind"]), nonEmpty(raw["id"])];
  return entityKind && id ? { entityKind, id } : undefined;
}

const localeLabels = (col: OperationDescriptor["collection"]): Readonly<Record<string, string>> =>
  col?.locales?.ru ?? col?.locales?.en ?? {};

export function buildFields(desc: OperationDescriptor, rows: readonly Row[]): RowFieldMeta[] {
  const col = desc.collection;
  const fieldMap = col?.fields ?? {};
  const baseCols = col?.columns ?? [];
  const rowKeys = rows[0] ? Object.keys(rows[0]) : [];
  const labels = localeLabels(col);
  return [...new Set([...baseCols, ...Object.keys(fieldMap), ...rowKeys])]
    .filter((k) => k !== "entityType")
    .map((key) => ({
      key,
      label: labels[`field-${key}`] ?? fieldMap[key] ?? key,
      format: "text",
      sortable: true,
    }));
}

const parseIntBound = (raw: unknown, fb: number, min: number, max: number): number =>
  typeof raw === "number" && Number.isInteger(raw) && raw >= min ? Math.min(raw, max) : fb;

function parseOpt<T>(raw: unknown, parse: (v: unknown) => T | undefined, err: string): T | undefined {
  if (raw === undefined) return undefined;
  const val = parse(raw);
  if (!val) throw new Error(err);
  return val;
}

export interface QueryRowsInput {
  readonly id: string;
  readonly search: string;
  readonly offset: number;
  readonly limit: number;
  readonly settings?: ViewSpec;
  readonly contextRef?: ObjectRef;
}

export function parseRowsInput(raw: unknown): QueryRowsInput {
  if (!isRec(raw)) throw new Error("Expected object");
  const id = nonEmpty(raw["id"]);
  if (!id) throw new Error("Expected id");
  const settings = parseOpt(raw["settings"], parseViewSpec, "Invalid view settings");
  const contextRef = parseOpt(raw["contextRef"], parseRef, "Invalid contextRef");
  return {
    id,
    search: typeof raw["search"] === "string" ? raw["search"].trim() : "",
    offset: parseIntBound(raw["offset"], 0, 0, 10000),
    limit: parseIntBound(raw["limit"], 50, 1, 200),
    ...(settings ? { settings } : {}),
    ...(contextRef ? { contextRef } : {}),
  };
}

export function parseJsonField<T>(raw: unknown, parse: (v: unknown) => T | undefined): T | undefined {
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  try {
    return parse(JSON.parse(raw));
  } catch {
    return undefined;
  }
}
