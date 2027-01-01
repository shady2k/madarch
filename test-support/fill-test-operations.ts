import { z } from "zod";
import { graphRow, type GraphRow } from "../packages/contracts/graph/src/index.ts";
import { defineOperation } from "../packages/contracts/operations/src/index.ts";

const runReply = graphRow.and(
  z.object({
    outcome: z.string(),
    value: graphRow.and(
      z.object({
        status: z.string(),
        skippedKinds: z.array(z.string()),
        producers: z.array(z.object({ producerId: z.string(), nodes: z.number(), edges: z.number() })),
        problems: z.array(graphRow.and(z.object({ message: z.string() }))),
      }),
    ),
  }),
);

export const fillRun = defineOperation<GraphRow, z.infer<typeof runReply>>("fill.run", (raw) => runReply.parse(raw));
