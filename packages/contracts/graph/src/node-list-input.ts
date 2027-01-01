import { z } from "zod";
import type { NodeListRelation } from "./index.ts";

const nonBlank = z.string().refine((value) => value.trim().length > 0);

const nodeListRelation: z.ZodType<NodeListRelation> = z.object({
  originId: nonBlank,
  key: nonBlank,
  direction: z.enum(["in", "out"]),
});

export const nodeListRelations = nodeListRelation.array();
