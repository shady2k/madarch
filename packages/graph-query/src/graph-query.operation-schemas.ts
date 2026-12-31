import {
  GRAPH_IMPACT_MAX_DEPTH,
  GRAPH_TRAVERSAL_MAX_FILTER_ITEMS,
  GRAPH_TRAVERSAL_MAX_LIMIT,
  MAX_BATCH_ITEMS,
} from "@madarch/contract-graph/operations";
import type { OperationSchema } from "@madarch/contract-operations";
import { listFilterDefinitions, listQueryProps } from "@madarch/entity-runtime";
import { jsonDictionary } from "@madarch/plugin-api";
import { MAX_SHOW_LIMIT } from "./inspect.ts";

const nonEmpty = { type: "string", minLength: 1 } as const;
const positiveInt = { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER } as const;

export const emptySchema = {
  type: "object",
  additionalProperties: false,
} as const;

export const showSchema = {
  type: "object",
  additionalProperties: false,
  required: ["id"],
  properties: {
    id: nonEmpty,
    include: {
      type: "array",
      items: { type: "string", enum: ["fields", "edges", "backlinks", "evidence"] },
    },
    limit: { ...positiveInt, maximum: MAX_SHOW_LIMIT },
    depth: { type: "integer", minimum: 1, maximum: 3 },
    direction: { type: "string", enum: ["in", "out", "both"] },
  },
} as const;

export const textSchema = {
  type: "object",
  additionalProperties: false,
  required: ["id"],
  properties: {
    id: nonEmpty,
    field: nonEmpty,
    lineStart: positiveInt,
    lineEnd: positiveInt,
    columnStart: positiveInt,
  },
} as const;

export const searchSchema = {
  ...emptySchema,
  definitions: listFilterDefinitions,
  properties: {
    sort: listQueryProps["sort"] as OperationSchema,
    filter: listQueryProps["filter"] as OperationSchema,
    relations: listQueryProps["relations"] as OperationSchema,
    offset: { ...positiveInt, minimum: 0 },
    query: nonEmpty,
    path: nonEmpty,
    type: nonEmpty,
    fields: jsonDictionary({ anyOf: [{ type: "string" }, { type: "number" }, { type: "boolean" }, { type: "null" }] }),
    cursor: nonEmpty,
    limit: { ...positiveInt, maximum: 100 },
  },
} as const;

const names = { type: "array", items: nonEmpty, maxItems: GRAPH_TRAVERSAL_MAX_FILTER_ITEMS } as const;

export const neighborsSchema = {
  ...emptySchema,
  required: ["id"],
  properties: {
    id: nonEmpty,
    direction: showSchema.properties.direction,
    relationTypes: names,
    nodeTypes: names,
    limit: { ...positiveInt, maximum: GRAPH_TRAVERSAL_MAX_LIMIT },
    cursor: nonEmpty,
    evidence: { type: "boolean" },
  },
} as const;

export const batchSchema = {
  ...emptySchema,
  required: ["ids"],
  properties: {
    ids: { ...names, minItems: 1, maxItems: MAX_BATCH_ITEMS },
    fields: { ...names, maxItems: MAX_BATCH_ITEMS },
  },
} as const;

export const impactSchema = {
  ...emptySchema,
  required: ["id"],
  properties: {
    id: nonEmpty,
    to: nonEmpty,
    direction: { type: "string", enum: ["dependents", "dependencies", "both"] },
    depth: { ...positiveInt, maximum: GRAPH_IMPACT_MAX_DEPTH },
    edgeTypes: names,
    entityTypes: names,
    cursor: nonEmpty,
    limit: { ...positiveInt, maximum: GRAPH_TRAVERSAL_MAX_LIMIT },
  },
} as const;

export const operationSchemas = [
  impactSchema,
  emptySchema,
  showSchema,
  textSchema,
  searchSchema,
  neighborsSchema,
  batchSchema,
] as const;
