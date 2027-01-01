import { z } from "zod";
import { graphRow, graphValue, type GraphRow } from "../packages/contracts/graph/src/index.ts";
import { entityTestOperations, defineEntityTestOperation } from "./entity-test-operations.ts";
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

const deterministicRunReply = graphRow.and(
  z.object({
    outcome: z.string(),
    value: graphRow.and(
      z.object({
        status: z.string(),
        commitSha: z.string(),
        nodesWritten: z.number(),
        edgesWritten: z.number(),
        skippedKinds: z.array(z.string()),
      }),
    ),
  }),
);
export const deterministicFillRun = defineOperation<GraphRow, z.infer<typeof deterministicRunReply>>(
  fillRun.name,
  (raw) => deterministicRunReply.parse(raw),
);
const planReply = z.object({ disabledKinds: z.array(z.string()) });
export const fillPlan = defineOperation<GraphRow, z.infer<typeof planReply>>("fill.plan", (raw) =>
  planReply.parse(raw),
);

export function fixtureFillOperations(kind: string) {
  return {
    upsert: defineOperation<GraphRow, GraphRow>(`${kind}.upsert`, (raw) => graphRow.parse(raw)),
    schema: defineOperation<GraphRow, GraphRow>(`${kind}.schema`, (raw) => graphRow.parse(raw)),
    resolve: defineOperation<GraphRow, GraphRow>(`${kind}.resolve`, (raw) => graphRow.parse(raw)),
    link: defineOperation<GraphRow, GraphRow>(`${kind}.relation.link`, (raw) => graphRow.parse(raw)),
  };
}

const fillOutcomeValue = graphRow.and(
  z.object({
    status: z.string(),
    nodesWritten: z.number(),
    problems: graphRow.and(z.object({ message: z.string() })).array(),
    producers: graphRow.and(z.object({ status: z.string(), nodes: z.number() })).array(),
  }),
);

export const fixtureFillRun = {
  dispatch: defineEntityTestOperation(fillRun.name, graphRow),
  seeded: defineEntityTestOperation(
    fillRun.name,
    z.object({
      value: z.object({ status: z.string(), producers: z.array(z.object({ producerId: z.string() })) }),
    }),
  ),
  diagnostics: defineEntityTestOperation(
    fillRun.name,
    graphRow.and(
      z.object({
        value: graphRow.and(z.object({ status: z.string(), nodesWritten: z.number(), problems: graphValue.array() })),
      }),
    ),
  ),
  outcome: defineEntityTestOperation(
    fillRun.name,
    graphRow.and(z.object({ outcome: z.string(), value: fillOutcomeValue.optional() })),
  ),
  status: defineEntityTestOperation("fill.status", graphRow),
  services: entityTestOperations("service").list,
  upsertService: defineEntityTestOperation("service.upsert", graphRow),
};
