import { z } from "zod";
import { graphRow, graphValue } from "../packages/contracts/graph/src/index.ts";
import { operations } from "../packages/contracts/operations/src/index.ts";
import type { createKernel } from "../packages/kernel/src/bootstrap.ts";
import {
  defineEntityTestOperation,
  entityDetailWithEdgesReply,
  entityPageWithTotalReply,
  entityWriteReply,
  type EntityCall,
} from "./entity-test-operations.ts";

export function entityRegressionCalls(kernel: ReturnType<typeof createKernel>): EntityCall {
  return (operation, input) => kernel.use(operations, (api) => operation.call(api, input));
}

const outcome = z.object({ outcome: z.string() });
const entity = z.object({ id: z.string() }).and(graphRow);
const relation = z.object({ id: z.string(), version: z.number(), active: z.boolean() }).and(graphRow);

export const entityRegressionOps = {
  discard: (name: string) => defineEntityTestOperation(name, graphValue.optional()),
  outcome: (name: string) => defineEntityTestOperation(name, outcome),
  create: (name: string) => defineEntityTestOperation(name, entityWriteReply.and(outcome)),
  writeEntity: (name: string) =>
    defineEntityTestOperation(name, outcome.extend({ value: z.object({ entity }).optional() })),
  detail: (name: string) => defineEntityTestOperation(name, entityDetailWithEdgesReply),
  missing: (name: string) => defineEntityTestOperation(name, entityDetailWithEdgesReply.nullable()),
  list: (name: string) => defineEntityTestOperation(name, entityPageWithTotalReply),
  relation: (name: string) =>
    defineEntityTestOperation(
      name,
      outcome.extend({ value: z.object({ relation, unchanged: z.boolean().optional() }).optional() }),
    ),
};
