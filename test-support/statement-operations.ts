import assert from "node:assert/strict";
import { graphRow, type GraphRow } from "../packages/contracts/graph/src/index.ts";
import type { JsonValue } from "../packages/contracts/object/src/index.ts";
import { defineOperation, type Operations, type TypedOperation } from "../packages/contracts/operations/src/index.ts";

export type StatementInput = Readonly<Record<string, JsonValue>>;
export type StatementCaller = <Out>(
  operation: Pick<TypedOperation<StatementInput, Out>, "call">,
  input: StatementInput,
) => Promise<Out>;

export function statementEntity(row: GraphRow): GraphRow & { id: string } {
  const entity = graphRow.parse(row.entity);
  assert.ok(typeof entity.id === "string");
  return { ...entity, id: entity.id };
}

export function statementEdges(edges: GraphRow["outgoing"]): GraphRow[] {
  return graphRow.array().parse(edges);
}

const page = graphRow.transform((row) => ({
  ...row,
  items: graphRow.array().parse(row.items),
}));

export const statementOperations = {
  upsert: defineOperation<
    StatementInput,
    { value: { entity: GraphRow & { id: string; version: number; text: string } } }
  >("statement.upsert", (raw) => {
    const row = graphRow.parse(raw);
    const value = graphRow.parse(row.value);
    const entity = statementEntity(value);
    assert.ok(typeof entity.version === "number");
    assert.ok(typeof entity.text === "string");
    return { ...row, value: { ...value, entity: { ...entity, version: entity.version, text: entity.text } } };
  }),
  get: defineOperation<StatementInput, GraphRow | null>("statement.get", (raw) =>
    raw === null ? null : graphRow.parse(raw),
  ),
  update: defineOperation<StatementInput, GraphRow>("statement.update", (raw) => graphRow.parse(raw)),
  link: defineOperation<StatementInput, GraphRow>("statement.relation.link", (raw) => graphRow.parse(raw)),
  unlink: defineOperation<StatementInput, GraphRow>("statement.relation.unlink", (raw) => graphRow.parse(raw)),
  invalidate: defineOperation<StatementInput, GraphRow>("statement.invalidate-source", (raw) => graphRow.parse(raw)),
  list: defineOperation<StatementInput, GraphRow>("statement.list", (raw) => graphRow.parse(raw)),
  search: defineOperation<StatementInput, GraphRow>("statement.search", (raw) => graphRow.parse(raw)),
  page: defineOperation<StatementInput, GraphRow & { items: GraphRow[] }>("statement.page", (raw) => page.parse(raw)),
  orphans: defineOperation<StatementInput, GraphRow & { items: GraphRow[] }>("statement.orphans", (raw) =>
    page.parse(raw),
  ),
  dependents: defineOperation<StatementInput, GraphRow & { items: GraphRow[] }>("statement.dependents", (raw) =>
    page.parse(raw),
  ),
};

export function statementKernelCalls(
  use: <Out>(run: (api: Operations) => Promise<Out>) => Promise<Out>,
): StatementCaller {
  return (operation, input) => use((api) => operation.call(api, input));
}
