import { graphOperation, graphOperationsClient } from "../packages/contracts/graph/src/operations.ts";
import { progressiveReads, snapshotOf } from "../packages/graph-query/src/index.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { graph, graphStorage, GRAPH_EVENTS } from "../packages/contracts/graph/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { createMemoryGraphStorage } from "../plugins/storage/graph-memory/src/index.ts";

const filterFacts = [
  { kind: "node", value: { id: "a", entityType: "item", tag: "GitHub", code: "1" } },
  { kind: "node", value: { id: "b", entityType: "item", tag: "github", code: "2" } },
  { kind: "edge", value: { id: "e1", fromId: "a", toId: "b", relationType: "links", active: true } },
];

void test("graph filters edgeEndpointId and nodeFields on fallback storage, validates inputs, and isolates cursors", async () => {
  const kernel = createKernel({
    plugins: [createMemoryGraphStorage(), createGraph()],
    grants: {
      "graph-storage-memory": { read: [], provide: [graphStorage] },
      "system.graph": { read: [graphStorage], provide: [{ ...graph, extensions: GRAPH_EVENTS }] },
    },
  });
  await kernel.start();
  try {
    const [sc, sig] = [{ graphId: "qf", subject: "alice", revision: "1" }, new AbortController().signal];
    const seeded = await kernel.use(graphStorage, (store) =>
      store.transaction(sc, sig, (tx) =>
        tx.upsert(
          filterFacts.map((fact) => ({ id: `${fact.kind}:${fact.value.id}`, fact, validFrom: "2026-01-01T00:00:00Z" })),
        ),
      ),
    );
    assert.equal(seeded.outcome, "committed");
    await kernel.use(graph, async (g) => {
      const nf = [
        { field: "tag", value: "GITHUB", ignoreCase: true },
        { field: "code", value: "1" },
      ];
      assert.equal((await g.read(sc, { nodeType: "item", nodeFields: nf }, sig)).items.length, 1);
      assert.equal((await g.read(sc, { nodeType: "item", nodeFields: [] }, sig)).items.length, 2);
      assert.equal((await g.read(sc, { edgeEndpointId: "a" }, sig)).items.length, 1);
      await assert.rejects(() => g.read(sc, { edgeEndpointId: "" }, sig), /Invalid edgeEndpointId/);
      await assert.rejects(() => g.read(sc, { nodeFields: [{ field: "", value: "x" }] }, sig), /Invalid nodeFields/);
      const ic = [{ field: "tag", value: "github", ignoreCase: true }];
      const cursor = (await g.read(sc, { nodeType: "item", nodeFields: ic, limit: 1 }, sig)).cursor;
      assert.ok(cursor);
      await assert.rejects(() => g.read(sc, { nodeType: "item", nodeFields: [], cursor }, sig), /Invalid cursor/);
    });
  } finally {
    await kernel.stop();
  }
});

void test("text pages preserve a Unicode character at the byte boundary and report provenance", async () => {
  const evidence = { verifiedAt: "2026-01-01T00:00:00Z", commitSha: "abc" };
  const text = "a".repeat(256 * 1024 - 1) + "😀\r\nnext";
  const scope = { graphId: "g", subject: "s", revision: "1" };
  const signal = new AbortController().signal;
  const snapshot = snapshotOf([{ kind: "node", value: { id: "a", text, evidence } }]);
  const ops = progressiveReads(() => Promise.resolve({ snapshot, scope, signal }), {
    resolve: (q) => q,
    save: (p) => p,
  });
  const context = { principal: { id: "s" }, workspaceId: "g", revision: "1", opaque: null, signal };
  const client = graphOperationsClient({
    async invoke(name, input) {
      const op = ops.find((spec) => spec.name === name);
      assert.ok(op);
      return op.handler(input, context);
    },
  });
  for (const result of await Promise.all([client.schema(), client.search({}), client.show({ id: "a" })])) {
    assert.ok("freshness" in result);
    assert.deepEqual(result.freshness, evidence);
  }
  await assert.rejects(client.text({ id: "a", lineStart: 2, lineEnd: 1 }), /End must not precede start/);
  const first = await client.text({ id: "a" });
  assert.equal(first.status, "found");
  assert.deepEqual(first.freshness, evidence);
  assert.equal(first.truncated, true);
  assert.equal(Buffer.byteLength(first.text), 256 * 1024 - 1);
  assert.deepEqual(first.continuation, { lineStart: 1, columnStart: 256 * 1024 });
  assert.ok(first.continuation);
  const second = await client.text({ id: "a", ...first.continuation });
  assert.equal(second.status, "found");
  assert.equal(second.text, "😀\nnext");
  assert.equal(second.truncated, false);
});

void test("invalid traversal inputs are rejected before graph reads", async () => {
  const signal = new AbortController().signal;
  const scope = { graphId: "g", subject: "s", revision: "1" };
  const snapshot = snapshotOf([]);
  let reads = 0;
  const specs = progressiveReads(
    () => {
      reads++;
      return Promise.resolve({ snapshot, scope, signal });
    },
    { resolve: (q) => q, save: (p) => p },
  );
  const context = { principal: { id: "s" }, workspaceId: "g", revision: "1", opaque: null, signal };
  for (const [descriptor, input] of [
    [graphOperation.neighbors, { id: "a", relationTypes: [""] }],
    [graphOperation.impact, { id: "a", depth: 21 }],
    [graphOperation.schema, { unexpected: true }],
  ] as const) {
    const operation = specs.find(({ name }) => name === descriptor.name);
    assert.ok(operation);
    await assert.rejects(operation.handler(input, context));
  }
  assert.equal(reads, 0);
});
