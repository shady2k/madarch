import { z } from "zod";
import { graphRow, type GraphRow } from "../packages/contracts/graph/src/index.ts";
import { defineOperation, type Operations, type TypedOperation } from "../packages/contracts/operations/src/index.ts";

export type EntityCall = <Result>(
  operation: Pick<TypedOperation<GraphRow, Result>, "call">,
  input: GraphRow,
) => Promise<Result>;

const entity = graphRow.and(z.object({ id: z.string() }));
export const entityWriteReply = graphRow.and(z.object({ value: z.object({ entity }) }));
export const entityDetailReply = graphRow.and(z.object({ entity }));
export const entityPageReply = graphRow.and(z.object({ items: entity.array() }));

export const entityDetailWithEdgesReply = entityDetailReply.and(
  z.object({ incoming: graphRow.array(), outgoing: graphRow.array() }),
);
export const entityPageWithTotalReply = entityPageReply.and(z.object({ total: z.number() }));

export function defineEntityTestOperation<Result>(name: string, output: z.ZodType<Result>) {
  return defineOperation<GraphRow, Result>(name, (raw) => output.parse(raw));
}

export function entityCalls(api: Operations): EntityCall {
  return (operation, input) => operation.call(api, input);
}
