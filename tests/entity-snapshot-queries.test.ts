import assert from "node:assert/strict";
import { test } from "bun:test";
import type { Graph, Query } from "../packages/contracts/graph/src/index.ts";
import type { OperationContext } from "../packages/contracts/operations/src/index.ts";
import { batchSnapshot, readSnapshot } from "../packages/entity-runtime/src/graph.ts";
import { operationsFor } from "../packages/entity-runtime/src/operations.ts";
import { readers } from "../plugins/entity/table/src/readers.ts";
import { schema } from "../plugins/entity/table/src/schema.ts";

test("graph reads and batch planning fold only valid node and edge facts", async () => {
  const node = { id: "table-1", entityType: "table", version: 2 };
  const edge = { id: "edge-1", relationType: "owns", fromId: node.id, toId: "peer", active: true };
  const items = [
    null,
    { kind: "node", value: [] },
    { kind: "node", value: node },
    { kind: "node", value: { ...node, version: 1 } },
    { kind: "edge", value: edge },
    { kind: "edge", value: { ...edge, id: "bad", active: "yes" } },
  ];
  const graph: Graph = {
    apply: () => Promise.resolve({ outcome: "committed" }),
    read: () => Promise.resolve({ items }),
  };
  const scope = { graphId: "fixture", subject: "reader", revision: "1" };
  const read = await readSnapshot(graph, scope, new AbortController().signal);
  const batch = batchSnapshot(items.map((fact, id) => ({ fact, id: String(id), validFrom: "2027-01-01T00:00:00Z" })));
  assert.deepEqual(read, batch);
  assert.deepEqual([...read.nodes.values()], [node]);
  assert.deepEqual([...read.edges.values()], [edge]);
  assert.deepEqual([...read.nodeIds], [node.id]);
});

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
  assert.equal(search.internalToWorkspace, true);
  assert.equal(read.internalToWorkspace, undefined);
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

test("only opted-in built-in writes declare a universal action", () => {
  const signal = new AbortController().signal;
  const scope = { graphId: "fixture", subject: "writer", revision: "1" };
  const graph: Graph = {
    apply: () => Promise.resolve({ outcome: "committed" }),
    read: () => Promise.resolve({ items: [] }),
  };
  const rt = { graph, signal, scope: () => scope, now: () => "2027-01-01T00:00:00Z" };
  const queries = { "preview.create": () => null };
  const defaults = operationsFor(rt, schema, queries);
  const restricted = operationsFor(rt, schema, queries, undefined, true, ["confirm"]);
  assert.deepEqual(
    defaults.flatMap((op) => op.universalWrite ?? []),
    ["create", "update", "confirm", "relation.link", "relation.unlink"],
  );
  assert.deepEqual(
    restricted.flatMap((op) => op.universalWrite ?? []),
    ["confirm"],
  );
  const custom = restricted.at(-1);
  assert.equal(custom?.name, "table.preview.create");
  assert.equal(custom.internalToWorkspace, undefined);
});
