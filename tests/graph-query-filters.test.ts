import assert from "node:assert/strict";
import { test } from "node:test";
import { graph, graphStorage, GRAPH_EVENTS } from "../packages/contracts/graph/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { createMemoryGraphStorage } from "../plugins/storage/graph-memory/src/index.ts";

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
    const items = [
      { kind: "node", value: { id: "a", entityType: "item", tag: "GitHub", code: "1" } },
      { kind: "node", value: { id: "b", entityType: "item", tag: "github", code: "2" } },
      { kind: "edge", value: { id: "e1", fromId: "a", toId: "b", relationType: "links", active: true } },
    ];
    await kernel.use(graph, async (g) => {
      await g.apply(sc, "seed", items, sig);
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
