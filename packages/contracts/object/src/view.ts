import type { JsonValue, ObjectRef } from "./types.ts";
import { MAX_JSON_VALUE_DEPTH } from "./validate.ts";

export type ViewDisplayMode = (typeof DISPLAY_MODES)[number];
export type ViewDensity = (typeof DENSITIES)[number];

export interface QuerySort {
  readonly field: string;
  readonly direction: "asc" | "desc";
}

type QueryFilterOp = (typeof LEAF_OPS)[number];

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

export const LEAF_OPS = ["eq", "neq", "in", "contains", "is-empty", "not-empty"] as const;
export const DISPLAY_MODES = ["table", "board", "tree"] as const;
export const DENSITIES = ["normal", "compact"] as const;
export const MAX_FILTER_DEPTH = 8;

const ref = (name: string) => ({ $ref: `#/definitions/${name}` });
const jsonRef = (depth: number) => ref(`viewJson${String(depth)}`);
const filterRef = (depth: number) => ref(`viewFilter${String(depth)}`);
const nonBlank = { type: "string", pattern: "\\S" } as const;
const closed = { type: "object", additionalProperties: false } as const;
const dictionaryKey = String.raw`^(?!(?:__proto__|constructor|prototype)(?![\s\S]))[\s\S]*$`;

function jsonAt(depth: number) {
  const child = depth === 0 ? { type: "null" } : jsonRef(depth - 1);
  return {
    anyOf: [
      { type: "null" },
      { type: "boolean" },
      { type: "string" },
      { type: "number" },
      { type: "array", items: child, ...(depth === 0 ? { maxItems: 0 } : {}) },
      depth === 0 ? closed : { ...closed, patternProperties: { [dictionaryKey]: child } },
    ],
  } as const;
}

function filterAt(depth: number) {
  return {
    anyOf: [
      ref("viewFilterLeaf"),
      {
        ...closed,
        required: ["op", "items"],
        properties: {
          op: { type: "string", enum: ["and", "or"] },
          items: {
            type: "array",
            items: depth === 0 ? ref("viewFilterLeaf") : filterRef(depth - 1),
            ...(depth === 0 ? { maxItems: 0 } : {}),
          },
        },
      },
    ],
  } as const;
}

/** Embed in `properties` and include `viewSpecDefinitions` at the operation schema root. */
export const viewSpecSchema = {
  ...closed,
  properties: {
    display: { type: "string", enum: DISPLAY_MODES },
    density: { type: "string", enum: DENSITIES },
    columns: { type: "array", items: nonBlank },
    hiddenColumns: { type: "array", items: nonBlank },
    sort: {
      ...closed,
      required: ["field", "direction"],
      properties: {
        field: nonBlank,
        direction: { type: "string", enum: ["asc", "desc"] },
      },
    },
    filter: filterRef(MAX_FILTER_DEPTH),
    groupBy: nonBlank,
  },
} as const;

export const viewSpecDefinitions = {
  ...Object.fromEntries(
    Array.from(
      { length: MAX_JSON_VALUE_DEPTH + 1 },
      (_, depth) => [`viewJson${String(depth)}`, jsonAt(depth)] as const,
    ),
  ),
  ...Object.fromEntries(
    Array.from(
      { length: MAX_FILTER_DEPTH + 1 },
      (_, depth) => [`viewFilter${String(depth)}`, filterAt(depth)] as const,
    ),
  ),
  viewFilterLeaf: {
    ...closed,
    required: ["op", "field"],
    properties: { op: { type: "string", enum: LEAF_OPS }, field: nonBlank, value: jsonRef(MAX_JSON_VALUE_DEPTH) },
  },
} as const;
