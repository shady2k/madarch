import assert from "node:assert/strict";
import { test } from "node:test";
import { graph, graphStorage, GRAPH_EVENTS } from "../packages/contracts/graph/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { createMemoryGraphStorage } from "../plugins/storage/graph-memory/src/index.ts";
import { verifyGraphStorageContract } from "./graph-storage-suite.ts";

const MEMORY_GRANTS = {
  "graph-storage-memory": { read: [], provide: [graphStorage] },
  "system.graph": { read: [graphStorage], provide: [{ ...graph, extensions: GRAPH_EVENTS }] },
} as const;

void test("graph-storage-memory satisfies the shared graphStorage contract", async () => {
  await verifyGraphStorageContract(
    () =>
      createKernel({
        plugins: [createMemoryGraphStorage(), createGraph()],
        grants: MEMORY_GRANTS,
      }),
    "mem",
  );
});

void test("graph-storage-memory exposes seeded items scoped by graphId", async () => {
  const kernel = createKernel({
    plugins: [
      createMemoryGraphStorage({
        graphId: "seed-g1",
        items: [{ id: "node:n1", fact: { kind: "node", value: { id: "n1" } }, validFrom: "2026-01-01T00:00:00Z" }],
      }),
      createGraph(),
    ],
    grants: MEMORY_GRANTS,
  });
  await kernel.start();
  try {
    await kernel.use(graph, async (svc) => {
      const hit = await svc.read(
        { graphId: "seed-g1", subject: "alice", revision: "1" },
        { asOf: "2026-02-01T00:00:00Z" },
        new AbortController().signal,
      );
      const miss = await svc.read(
        { graphId: "seed-g2", subject: "alice", revision: "1" },
        { asOf: "2026-02-01T00:00:00Z" },
        new AbortController().signal,
      );
      assert.equal(hit.items.length, 1);
      assert.equal(miss.items.length, 0);
    });
  } finally {
    await kernel.stop();
  }
});
