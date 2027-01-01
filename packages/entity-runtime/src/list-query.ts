import {
  nodeListFilter,
  nodeListRelations,
  type NodeListFilter,
  type NodeListQuery,
  type NodeListRelation,
  type NodeListSort,
} from "@madarch/contract-graph";
import type { OperationSchema } from "@madarch/contract-operations";
import { isRecord as isRec, type RecordData } from "./graph.ts";
import { closed, nonBlank, text } from "./input-schema.ts";

const LEAF_OPS = ["eq", "neq", "in", "contains", "is-empty", "not-empty"] as const;
const MAX_FILTER_DEPTH = 10;

const scalarValue: OperationSchema = {
  anyOf: [{ type: "string" }, { type: "number" }, { type: "boolean" }, { type: "null" }],
};

const filterValue: OperationSchema = {
  anyOf: [...scalarValue.anyOf, { type: "array", items: scalarValue }],
};

const filterRef = (name: string) => ({ $ref: `#/definitions/${name}` }) as unknown as OperationSchema;

function filterAt(depth: number): OperationSchema {
  return {
    anyOf: [
      filterRef("listFilterLeaf"),
      {
        type: "object",
        additionalProperties: false,
        required: ["op", "items"],
        properties: {
          op: { type: "string", enum: ["and", "or"] },
          items: {
            type: "array",
            items: depth === 0 ? filterRef("listFilterLeaf") : filterRef(`listFilter${String(depth - 1)}`),
            ...(depth === 0 ? { maxItems: 0 } : {}),
          },
        },
      },
    ],
  } as OperationSchema;
}

export const listFilterDefinitions: Readonly<Record<string, OperationSchema>> = {
  listFilterLeaf: closed(
    {
      op: { type: "string", enum: LEAF_OPS },
      field: nonBlank,
      value: filterValue,
    },
    ["op", "field"],
  ),
  ...Object.fromEntries(
    Array.from(
      { length: MAX_FILTER_DEPTH + 1 },
      (_, depth) => [`listFilter${String(depth)}`, filterAt(depth)] as const,
    ),
  ),
};

const listSortSchema: OperationSchema = closed(
  { field: nonBlank, direction: { type: "string", enum: ["asc", "desc"] } },
  ["field", "direction"],
);

const listRelationSchema: OperationSchema = closed(
  { originId: nonBlank, key: nonBlank, direction: { type: "string", enum: ["in", "out"] } },
  ["originId", "key", "direction"],
);

export const listQueryProps: Readonly<Record<string, OperationSchema>> = {
  search: text,
  sort: listSortSchema,
  filter: filterRef(`listFilter${String(MAX_FILTER_DEPTH)}`),
  relations: { type: "array", items: listRelationSchema },
};

export const closedListSchema = (
  properties: Readonly<Record<string, OperationSchema>>,
  required: readonly string[] = [],
): OperationSchema => ({
  ...closed({ ...properties, ...listQueryProps }, required),
  definitions: listFilterDefinitions,
});

function parseIntBound(input: RecordData, field: "offset" | "limit", fallback: number, min: number, max: number) {
  const raw = input[field];
  return typeof raw === "number" && Number.isInteger(raw) && raw >= min ? Math.min(raw, max) : fallback;
}

function listSort(input: RecordData): NodeListSort | undefined {
  const raw = input["sort"];
  if (!isRec(raw)) return undefined;
  const { field, direction } = raw;
  return typeof field === "string" && field.trim() && (direction === "asc" || direction === "desc")
    ? { field, direction }
    : undefined;
}

function listWhere(input: RecordData): RecordData | undefined {
  const raw = input["where"];
  return isRec(raw) && Object.keys(raw).length > 0 ? raw : undefined;
}

function listSearch(input: RecordData): string | undefined {
  const raw = input["search"];
  return typeof raw === "string" ? raw.trim() || undefined : undefined;
}

function listFilter(input: RecordData, extraFilter?: NodeListFilter): NodeListFilter | undefined {
  const raw = input["filter"];
  const filter = isRec(raw) ? (extraFilter ? { op: "and", items: [extraFilter, raw] } : raw) : extraFilter;
  if (filter === undefined) return undefined;
  const result = nodeListFilter.safeParse(filter);
  if (!result.success) throw new Error("Invalid filter");
  return result.data;
}

function listRelations(input: RecordData): readonly NodeListRelation[] | undefined {
  const raw = input["relations"];
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const result = nodeListRelations.safeParse(raw);
  if (!result.success) throw new Error("Invalid relation filter");
  return result.data;
}

export function buildNodeListQuery(nodeType: string, input: RecordData, extraFilter?: NodeListFilter): NodeListQuery {
  const offset = parseIntBound(input, "offset", 0, 0, Number.MAX_SAFE_INTEGER);
  const limit = parseIntBound(input, "limit", 100, 1, 500);
  const where = listWhere(input);
  const search = listSearch(input);
  const sort = listSort(input);
  const filter = listFilter(input, extraFilter);
  const relations = listRelations(input);
  return {
    nodeType,
    offset,
    limit,
    ...(where ? { where } : {}),
    ...(filter ? { filter } : {}),
    ...(search ? { search } : {}),
    ...(sort ? { sort } : {}),
    ...(relations ? { relations } : {}),
  };
}
