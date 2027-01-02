import { z } from "zod";
import type { NodeListFilter, NodeListRelation } from "./index.ts";

import { graphValue } from "./graph-values.ts";

const nonBlank = z.string().refine((value) => value.trim().length > 0);

const nodeListRelation: z.ZodType<NodeListRelation> = z.object({
  originId: nonBlank,
  key: nonBlank,
  direction: z.enum(["in", "out"]),
});

export const nodeListRelations = nodeListRelation.array();

const nodeListFilterLeaf = z
  .object({
    op: z.enum(["eq", "neq", "in", "contains", "is-empty", "not-empty"]),
    field: nonBlank,
    value: graphValue.optional(),
    items: z.never().optional(),
  })
  .refine((leaf) => !("items" in leaf));

function filterAt(depth: number): z.ZodType<NodeListFilter> {
  const item = depth === 0 ? z.never() : filterAt(depth - 1);
  return z.union([nodeListFilterLeaf, z.object({ op: z.enum(["and", "or"]), items: item.array() })]);
}

// Two levels beyond the published entity input allow additional filters to be composed.
export const nodeListFilter = filterAt(12);
