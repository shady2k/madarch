import type { NodeListFilter, NodeListQuery, NodeListRelation, NodeListSort } from "@madarch/contract-graph";
import type { OperationSchema } from "@madarch/contract-operations";
import { closed, nonBlank, text } from "./input-schema.ts";

const LEAF_OPS = ["eq", "neq", "in", "contains", "is-empty", "not-empty"] as const;
const MAX_FILTER_DEPTH = 10;

const scalarValue: OperationSchema = {
  anyOf: [{ type: "string" }, { type: "number" }, { type: "boolean" }, { type: "null" }],
};

const filterValue: OperationSchema = {
  anyOf: [...(scalarValue.anyOf ?? []), { type: "array", items: scalarValue }],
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

const isRec = (v: unknown): v is Readonly<Record<string, unknown>> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function parseIntBound(raw: unknown, fallback: number, min: number, max: number): number {
  return typeof raw === "number" && Number.isInteger(raw) && raw >= min ? Math.min(raw, max) : fallback;
}

export function buildNodeListQuery(
  nodeType: string,
  input: Readonly<Record<string, unknown>>,
  extraFilter?: NodeListFilter,
): NodeListQuery {
  const offset = parseIntBound(input["offset"], 0, 0, Number.MAX_SAFE_INTEGER);
  const limit = parseIntBound(input["limit"], 100, 1, 500);
  const whereRaw = input["where"];
  const where = isRec(whereRaw) && Object.keys(whereRaw).length > 0 ? whereRaw : undefined;
  const searchRaw = typeof input["search"] === "string" ? input["search"].trim() : "";
  const search = searchRaw || undefined;
  const sortRaw = input["sort"];
  const sort =
    isRec(sortRaw) &&
    typeof sortRaw["field"] === "string" &&
    sortRaw["field"].trim() &&
    (sortRaw["direction"] === "asc" || sortRaw["direction"] === "desc")
      ? (sortRaw as unknown as NodeListSort)
      : undefined;
  const inputFilter = isRec(input["filter"]) ? (input["filter"] as unknown as NodeListFilter) : undefined;
  const filter =
    inputFilter && extraFilter
      ? { op: "and" as const, items: [extraFilter, inputFilter] }
      : (inputFilter ?? extraFilter);
  const relsRaw = input["relations"];
  const relations =
    Array.isArray(relsRaw) && relsRaw.length > 0 ? (relsRaw as unknown as readonly NodeListRelation[]) : undefined;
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
