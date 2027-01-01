import { z } from "zod";
import { graphRow, graphValue } from "../packages/contracts/graph/src/index.ts";
import { defineEntityTestOperation } from "./entity-test-operations.ts";

const run = graphRow.and(
  z.object({ ruleId: z.string(), status: z.string(), startedAt: z.string(), finishedAt: z.string().nullish() }),
);
const progress = z.object({ kind: z.string(), value: graphValue.optional() });
export const automationTestOps = {
  getRun: defineEntityTestOperation("automation.run.get", z.object({ run, progress: progress.array().optional() })),
  listRuns: defineEntityTestOperation(
    "automation.run.list",
    graphRow.and(
      z.object({
        items: run.and(z.object({ trigger: graphRow.nullish() })).array(),
      }),
    ),
  ),
  getRule: defineEntityTestOperation("automation.rule.get", z.object({ rule: z.object({ revision: z.string() }) })),
};
