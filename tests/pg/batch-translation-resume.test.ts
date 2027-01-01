import { test, expect } from "bun:test";
import { createKernel } from "../../packages/kernel/src/bootstrap.ts";
import { graph, graphStorage, GRAPH_EVENTS, type Scope } from "../../packages/contracts/graph/src/index.ts";
import { storage } from "../../packages/contracts/storage/src/index.ts";
import { createGraph } from "../../plugins/data/graph/src/index.ts";
import { createPostgres } from "../../plugins/storage/postgres/src/index.ts";
import { createPostgresGraphStorage } from "../../plugins/storage/graph/src/index.ts";
import { PG_URL, NO_ABORT } from "./pg-helpers.ts";
const make = () =>
  createKernel({
    plugins: [createPostgres({ connectionString: PG_URL }), createPostgresGraphStorage(), createGraph()],
    grants: {
      postgres: { read: [], provide: [storage] },
      "graph-storage-postgres": { read: [storage], provide: [graphStorage] },
      "system.graph": { read: [graphStorage], provide: [{ ...graph, extensions: GRAPH_EVENTS }] },
    },
  });
const resumeScope = (): Scope => ({
  graphId: `resume-${crypto.randomUUID()}`,
  subject: "test",
  revision: "1",
  audit: {
    actor: { kind: "user", id: "test", name: "Test user" },
    via: "web",
    effectivePrincipal: { id: "test", revision: "1", scope: { permissions: [] } },
  },
});
test("batch cursor survives interruption and restart", async () => {
  const scope = resumeScope();
  const signal = NO_ABORT();
  const first = make();
  await first.start();
  try {
    await first.use(graph, async (g) => {
      const changes = ["a", "b"].map((id) => ({ kind: "node", value: { id, entityType: "item", version: 1 } }));
      expect(
        (
          await g.apply(scope, "batch", [], signal, undefined, {
            ids: ["node:a", "node:b"],
            intent: "resume",
            progress: { runId: "run", producerId: "test", processed: 2, total: 2 },
            prepare: () => ({ changes, items: [] }),
          })
        ).outcome,
      ).toBe("committed");
      await g.checkpointBatchTranslation!(scope, "batch", 1, signal);
    });
  } finally {
    await first.stop();
  }
  const second = make();
  await second.start();
  try {
    await second.use(graph, async (g) => {
      const offset = await g.batchTranslationOffset!(scope, "batch", signal);
      expect(offset).toBe(1);
      expect(
        (await g.listBatchTranslationTargets!(scope, "batch", offset, 100, signal)).items.map((x) => x.id),
      ).toEqual(["b"]);
    });
  } finally {
    await second.stop();
  }
});
