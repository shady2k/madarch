import assert from "node:assert/strict";
import { test } from "bun:test";
import type { Graph, Query } from "../packages/contracts/graph/src/index.ts";
import type { OperationContext } from "../packages/contracts/operations/src/index.ts";
import { operationsFor } from "../packages/entity-runtime/src/operations.ts";
import { readers } from "../plugins/entity/table/src/readers.ts";
import { schema } from "../plugins/entity/table/src/schema.ts";

test("entity search selects its node type while custom readers receive the snapshot", async () => {
  const queries: Query[] = [];
  const table = { id: "table-1", entityType: "table", name: "orders" };
  const backend: Graph = {
    apply: () => Promise.resolve({ outcome: "committed" }),
    read(queryScope, query) {
      assert.equal(queryScope.graphId, "fixture");
      queries.push(query);
      return Promise.resolve({ items: [{ kind: "node", value: table }] });
    },
  };
  const signal = new AbortController().signal;
  const scope = { graphId: "fixture", subject: "reader", revision: "1" };
  const ctx: OperationContext = {
    signal,
    principal: { id: scope.subject, types: ["*"] },
    workspaceId: scope.graphId,
    revision: scope.revision,
    opaque: null,
  };
  const rt = { graph: backend, signal, scope: () => scope, now: () => "2027-01-01T00:00:00Z" };
  const ops = operationsFor(rt, schema, { readers });
  const search = ops.find(({ name }) => name === "table.search");
  const read = ops.find(({ name }) => name === "table.readers");
  assert.ok(search && read);
  assert.deepEqual(await search.handler({ query: "orders" }, ctx), {
    total: 1,
    items: [{ ...table, shortId: null, summary: null, createdBy: null }],
  });
  assert.deepEqual(await read.handler({ id: table.id }, ctx), { table, items: [] });
  assert.equal(await read.handler({ id: "missing" }, ctx), null);
  assert.deepEqual(
    queries.map(({ nodeType }) => nodeType),
    ["table", undefined, undefined],
  );
});
