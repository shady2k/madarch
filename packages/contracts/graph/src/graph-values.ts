import { z } from "zod";
import type { Page } from "./index.ts";

// In-process results may still contain optional properties that the serializer omits.
export type GraphValue = null | boolean | number | string | GraphValue[] | GraphRow;
export interface GraphRow {
  readonly [field: string]: GraphValue | undefined;
}

export const graphValue: z.ZodType<GraphValue> = z.lazy(() =>
  z.union([z.null(), z.boolean(), z.number(), z.string(), z.array(graphValue), graphRow]),
);
export const graphRow: z.ZodType<GraphRow> = z.record(z.string(), graphValue.optional());

const fact = z.object({
  kind: z.enum(["node", "edge"]),
  value: z.object({ id: z.string() }).catchall(graphValue.optional()),
});
const support = z.object({
  id: graphValue.optional(),
  validFrom: graphValue.optional(),
  revokedAt: graphValue.optional(),
});
const wrapped = support.extend({ fact });
const bare = support.extend(fact.shape).transform(({ kind, value, ...row }) => ({ ...row, fact: { kind, value } }));
const readRow = z.union([wrapped, bare]);

export function decodeGraphReadRow(raw: Page["items"][number]) {
  const result = readRow.safeParse(raw);
  return result.success ? result.data : undefined;
}

const graphBatchItem = z.object({ id: z.string(), changed: z.boolean() });
export type GraphBatchItem = Readonly<z.infer<typeof graphBatchItem>>;
export const graphBatchItems = graphBatchItem.array();
