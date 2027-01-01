import assert from "node:assert/strict";
import { test } from "bun:test";
import { graph, graphStorage } from "../packages/contracts/graph/src/index.ts";
import { commitBatch } from "../packages/entity-runtime/src/batch.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { createMemoryGraphStorage } from "../plugins/storage/graph-memory/src/index.ts";

test("the graph persists and replays the batch item summary without the prepared payload", async () => {
  const plugins = [createMemoryGraphStorage(), createGraph()];
  const grants = Object.fromEntries(
    plugins.map(({ manifest }) => [manifest.id, { read: manifest.requires, provide: manifest.provides }]),
  );
  const kernel = createKernel({ plugins, grants });
  const scope = { graphId: "fixture", subject: "fixture", revision: "1" };
  const signal = new AbortController().signal;
  const input = {
    requestId: "batch",
    items: [{ id: "row" }],
    progress: { runId: "run", producerId: "producer", processed: 1, total: 1 },
  };
  const item = { id: "row", changed: false };
  const expected = { outcome: "committed", value: { entity: [item], changedCount: 0 } };
  await kernel.start();
  try {
    await kernel.use(graph, async (backend) => {
      const plan = () => [{ changes: [], item, value: { internal: true } }];
      assert.deepEqual(await commitBatch(backend, { scope, signal }, input, [], plan), expected);
      const replay = () => assert.fail("replay must not rebuild the batch plan");
      assert.deepEqual(await commitBatch(backend, { scope, signal }, input, [], replay), expected);
      await kernel.use(graphStorage, (storage) =>
        storage.transaction(scope, signal, async (tx) => {
          const saved = await tx.receipt(input.requestId);
          assert.ok(saved && saved.includes('"changed":false'));
          await tx.record("damaged", saved.replace('"changed":false', '"changed":"false"'));
        }),
      );
      const damaged = await commitBatch(backend, { scope, signal }, { ...input, requestId: "damaged" }, [], replay);
      assert.deepEqual(damaged, { outcome: "unknown" });
    });
  } finally {
    await kernel.stop();
  }
});
