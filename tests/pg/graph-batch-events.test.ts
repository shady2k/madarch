import assert from "node:assert/strict";
import { test } from "node:test";
import { eventLog } from "../../packages/contracts/event-log/src/index.ts";
import { graph, GRAPH_EVENTS, graphStorage, type Graph } from "../../packages/contracts/graph/src/index.ts";
import { storage } from "../../packages/contracts/storage/src/index.ts";
import { createKernel } from "../../packages/kernel/src/bootstrap.ts";
import { createGraph } from "../../plugins/data/graph/src/index.ts";
import { createPostgresGraphStorage } from "../../plugins/storage/graph/src/index.ts";
import { createPostgres } from "../../plugins/storage/postgres/src/index.ts";
import { NO_ABORT, PG_URL } from "./pg-helpers.ts";

function createGraphKernel() {
  return createKernel({
    plugins: [
      createPostgres({ connectionString: PG_URL, eventLog: true }),
      createPostgresGraphStorage(),
      createGraph(),
    ],
    grants: {
      postgres: { read: [], provide: [storage, eventLog] },
      "graph-storage-postgres": { read: [storage], provide: [graphStorage] },
      "system.graph": { read: [graphStorage], provide: [{ ...graph, extensions: GRAPH_EVENTS }] },
    },
  });
}

async function applyBatchAndSingle(g: Graph, scope: Parameters<Graph["apply"]>[0], signal: AbortSignal) {
  const batchResult = await g.apply(scope, "batch-req-1", [], signal, undefined, {
    ids: ["node:a", "node:b", "edge:e1"],
    intent: "batch-events-test",
    progress: { runId: "run-1", producerId: "test", processed: 3, total: 3 },
    prepare: () => ({
      changes: [
        { kind: "node", value: { id: "a", entityType: "component", version: 1 } },
        { kind: "node", value: { id: "b", entityType: "component", version: 1 } },
        { kind: "edge", value: { id: "e1", from: "a", to: "b", relationType: "uses", version: 1 } },
      ],
      items: [],
    }),
  });
  assert.equal(batchResult.outcome, "committed");
  const singleResult = await g.apply(
    scope,
    "single-req-1",
    [{ kind: "node", value: { id: "c", entityType: "component", version: 1 } }],
    signal,
  );
  assert.equal(singleResult.outcome, "committed");
}

async function readLoggedEvents(
  kernel: ReturnType<typeof createGraphKernel>,
  workspaceId: string,
  signal: AbortSignal,
) {
  return kernel.use(storage, async (svc) => {
    const res = await svc.transaction(signal, (tx) =>
      tx.query("SELECT topic, payload FROM madarch_events WHERE workspace_id = $1 ORDER BY seq", [workspaceId]),
    );
    assert.equal(res.outcome, "committed");
    return res.value.rows as { topic: string; payload: Record<string, unknown> }[];
  });
}

void test(
  "applyChunk records only summary events while single apply keeps entity.created",
  { timeout: 15_000 },
  async () => {
    const workspaceId = `batch-ev-${crypto.randomUUID()}`;
    const scope = { graphId: workspaceId, subject: "test", revision: "1" };
    const signal = NO_ABORT();
    const kernel = createGraphKernel();
    await kernel.start();
    try {
      await kernel.use(graph, (g) => applyBatchAndSingle(g, scope, signal));
      const logged = await readLoggedEvents(kernel, workspaceId, signal);
      assert.deepEqual(
        logged.map((row) => row.topic),
        ["fill.chunk.completed", "graph.batch.committed", "entity.created"],
      );
      const committed = logged.find((row) => row.topic === "graph.batch.committed");
      assert.ok(committed);
      assert.deepEqual(committed.payload.counts, { "entity.created": 2, "relation.created": 1 });
      assert.deepEqual(committed.payload.affectedTypes, ["component", "uses"]);
      assert.equal(committed.payload.hasTranslationTargets, true);
    } finally {
      await kernel.stop();
    }
  },
);
