import { allowsWorkspaceEntityRelation } from "../../apps/madarch/src/entities.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { eventLog } from "../../packages/contracts/event-log/src/index.ts";
import { graph, GRAPH_EVENTS, graphStorage, type Graph } from "../../packages/contracts/graph/src/index.ts";
import { graphRow } from "../../packages/contracts/graph/src/graph-values.ts";
import { storage } from "../../packages/contracts/storage/src/index.ts";
import { createKernel } from "../../packages/kernel/src/bootstrap.ts";
import { createGraph } from "../../plugins/data/graph/src/index.ts";
import { createPostgresGraphStorage } from "../../plugins/storage/graph/src/index.ts";
import { createPostgres } from "../../plugins/storage/postgres/src/index.ts";
import { NO_ABORT, PG_URL } from "./pg-helpers.ts";

const userScope = (graphId: string) =>
  ({
    graphId,
    subject: "test",
    revision: "1",
    audit: {
      actor: { kind: "user", id: "test", name: "Test user" },
      via: "web",
      effectivePrincipal: { id: "test", revision: "1", scope: { permissions: [] } },
    },
  }) as const;

function createGraphKernel(policy?: Parameters<typeof createGraph>[0]) {
  return createKernel({
    plugins: [
      createPostgres({ connectionString: PG_URL, eventLog: true }),
      createPostgresGraphStorage(),
      createGraph(policy),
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
    return res.value.rows.map(({ topic, payload }) => {
      assert.equal(typeof topic, "string");
      return { topic, payload: graphRow.parse(payload) };
    });
  });
}

void test(
  "applyChunk records only summary events while single apply keeps entity.created",
  { timeout: 15_000 },
  async () => {
    const workspaceId = `batch-ev-${crypto.randomUUID()}`;
    const scope = userScope(workspaceId);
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

void test("PostgreSQL rejects a cycle within an import batch and across committed links", async () => {
  const policy = Object.assign(() => true, { acyclicGroup: (type: string) => (type === "partOf" ? type : undefined) });
  const kernel = createGraphKernel(policy);
  const scope = userScope(`cycle-${crypto.randomUUID()}`);
  const signal = NO_ABORT();
  const node = (id: string) => ({ kind: "node" as const, value: { id, entityType: "component" } });
  const edge = (id: string, fromId: string, toId: string) => ({
    kind: "edge" as const,
    value: { id, fromId, toId, relationType: "partOf", active: true },
  });
  await kernel.start();
  try {
    await kernel.use(graph, async (g) => {
      const changes = [node("a"), node("b"), edge("ab", "a", "b"), edge("ba", "b", "a")];
      const batch = await g.apply(scope, "cyclic-import", [], signal, undefined, {
        ids: ["node:a", "node:b", "edge:ab", "edge:ba"],
        intent: "cyclic-import",
        progress: { runId: "cycle", producerId: "test", processed: 4, total: 4 },
        prepare: () => ({ changes, items: [] }),
      });
      assert.equal(batch.outcome, "rolled_back");
      assert.equal((await g.apply(scope, "acyclic", changes.slice(0, 3), signal)).outcome, "committed");
      assert.equal((await g.apply(scope, "reverse", [edge("ba", "b", "a")], signal)).outcome, "rolled_back");
      assert.equal((await g.apply(scope, "self", [edge("aa", "a", "a")], signal)).outcome, "rolled_back");
    });
  } finally {
    await kernel.stop();
  }
});

void test("disabled exact endpoint blocks new links and preserves committed links", async () => {
  const active = new Set(["test-case", "requirement"]);
  const kernel = createGraphKernel((type, from, to) =>
    allowsWorkspaceEntityRelation(type, from, to, (id) => active.has(id)),
  );
  const scope = userScope(`exact-${crypto.randomUUID()}`);
  const signal = NO_ABORT();
  const edge = (id: string) => ({
    kind: "edge",
    value: { id, fromId: "test", toId: "req", relationType: "verifies", active: true },
  });
  await kernel.start();
  try {
    await kernel.use(graph, async (g) => {
      const create = await g.apply(
        scope,
        "create",
        [
          { kind: "node", value: { id: "test", entityType: "test-case" } },
          { kind: "node", value: { id: "req", entityType: "requirement" } },
          edge("original"),
        ],
        signal,
      );
      assert.equal(create.outcome, "committed");
      active.delete("requirement");
      assert.equal((await g.apply(scope, "blocked", [edge("blocked")], signal)).outcome, "rolled_back");
      active.add("requirement");
      const result = await g.read(
        scope,
        { ids: ["edge:original", "edge:blocked"], includeJustifications: true },
        signal,
      );
      assert.equal(result.items.length, 1);
      assert.match(JSON.stringify(result.items), /edge:original/);
    });
  } finally {
    await kernel.stop();
  }
});
