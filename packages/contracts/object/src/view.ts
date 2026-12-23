import type { JsonValue, ObjectRef } from "./types.ts";
import { isJsonValue, isPlainRecord, nonEmptyString } from "./validate.ts";

export type ViewDisplayMode = "table" | "board" | "tree";
export type ViewDensity = "normal" | "compact";

export interface QuerySort {
  readonly field: string;
  readonly direction: "asc" | "desc";
}

export type QueryFilterOp = "eq" | "neq" | "in" | "contains" | "is-empty" | "not-empty";

export interface QueryFilterLeaf {
  readonly op: QueryFilterOp;
  readonly field: string;
  readonly value?: JsonValue;
}

export interface QueryFilterGroup {
  readonly op: "and" | "or";
  readonly items: readonly QueryFilter[];
}

export type QueryFilter = QueryFilterLeaf | QueryFilterGroup;

export interface ViewSpec {
  readonly display?: ViewDisplayMode;
  readonly density?: ViewDensity;
  readonly columns?: readonly string[];
  readonly hiddenColumns?: readonly string[];
  readonly sort?: QuerySort;
  readonly filter?: QueryFilter;
  readonly groupBy?: string;
}

export interface RowFieldMeta {
  readonly key: string;
  readonly label: string;
  readonly format: string;
  readonly sortable: boolean;
}

export interface RowsResult {
  readonly format: "row-set";
  readonly version: "1.0.0";
  readonly rows: readonly Readonly<Record<string, JsonValue>>[];
  readonly total: number;
  readonly offset: number;
  readonly limit: number;
  readonly source: ObjectRef;
  readonly entityKind?: string;
  readonly idField?: string;
  readonly keyField?: string;
  readonly titleField?: string;
  readonly fields?: readonly RowFieldMeta[];
  readonly view?: ViewSpec;
}

const LEAF_OPS = new Set<string>(["eq", "neq", "in", "contains", "is-empty", "not-empty"]);
const DISPLAY_MODES = new Set<string>(["table", "board", "tree"]);
const DENSITIES = new Set<string>(["normal", "compact"]);

export function parseQuerySort(raw: unknown): QuerySort | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const field = nonEmptyString(raw.field);
  const direction = raw.direction;
  if (!field || (direction !== "asc" && direction !== "desc")) return undefined;
  return { field, direction };
}

function parseFilterGroup(op: "and" | "or", rawItems: unknown, depth: number): QueryFilterGroup | undefined {
  if (!Array.isArray(rawItems)) return undefined;
  const items: QueryFilter[] = [];
  for (const entry of rawItems) {
    const parsed = parseQueryFilter(entry, depth - 1);
    if (!parsed) return undefined;
    items.push(parsed);
  }
  return { op, items };
}

function parseFilterLeaf(op: string, raw: Readonly<Record<string, unknown>>): QueryFilterLeaf | undefined {
  if (!LEAF_OPS.has(op)) return undefined;
  const field = nonEmptyString(raw.field);
  if (!field) return undefined;
  if (raw.value !== undefined && !isJsonValue(raw.value)) return undefined;
  return { op: op as QueryFilterOp, field, ...(raw.value !== undefined ? { value: raw.value } : {}) };
}

export function parseQueryFilter(raw: unknown, depth = 8): QueryFilter | undefined {
  if (depth < 0 || !isPlainRecord(raw) || typeof raw.op !== "string") return undefined;
  if (raw.op === "and" || raw.op === "or") return parseFilterGroup(raw.op, raw.items, depth);
  return parseFilterLeaf(raw.op, raw);
}

function parseStringList(raw: unknown): readonly string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out = raw.filter((v): v is string => typeof v === "string" && v.trim().length > 0);
  return out.length === raw.length ? out : undefined;
}

function parseOptional<T>(
  raw: unknown,
  parse: (v: unknown) => T | undefined,
): { readonly ok: boolean; readonly val?: T } {
  if (raw === undefined) return { ok: true };
  const val = parse(raw);
  return val !== undefined ? { ok: true, val } : { ok: false };
}

const parseMode = (v: unknown): ViewDisplayMode | undefined =>
  typeof v === "string" && DISPLAY_MODES.has(v) ? (v as ViewDisplayMode) : undefined;
const parseDensity = (v: unknown): ViewDensity | undefined =>
  typeof v === "string" && DENSITIES.has(v) ? (v as ViewDensity) : undefined;

const VIEW_SPEC_PARSERS: readonly (readonly [keyof ViewSpec, (v: unknown) => unknown])[] = [
  ["display", parseMode],
  ["density", parseDensity],
  ["columns", parseStringList],
  ["hiddenColumns", parseStringList],
  ["sort", parseQuerySort],
  ["filter", parseQueryFilter],
  ["groupBy", nonEmptyString],
];

export function parseViewSpec(raw: unknown): ViewSpec | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const out: Record<string, unknown> = {};
  for (const [key, parse] of VIEW_SPEC_PARSERS) {
    const res = parseOptional(raw[key], parse);
    if (!res.ok) return undefined;
    if (res.val !== undefined) out[key] = res.val;
  }
  return out as ViewSpec;
}
