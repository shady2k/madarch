import { z } from "zod";
import { graphValue, type GraphValue } from "./graph-values.ts";

export interface GraphObservation {
  readonly types: readonly {
    readonly type: GraphValue;
    readonly count: number;
    readonly fields: readonly string[];
    readonly kinds: readonly GraphValue[];
  }[];
  readonly relations: readonly (GraphValue | undefined)[];
  readonly freshness: { readonly verifiedAt: string | null; readonly commitSha: string | null };
}

export const graphObservation: z.ZodType<GraphObservation> = z.object({
  types: z.array(
    z.object({
      type: graphValue,
      count: z.int().nonnegative(),
      fields: z.array(z.string()),
      kinds: z.array(graphValue),
    }),
  ),
  // Snapshots can hold an unset relation type; PostgreSQL represents it as JSON null.
  relations: z.array(graphValue.optional()),
  freshness: z.object({ verifiedAt: z.string().nullable(), commitSha: z.string().nullable() }),
});
