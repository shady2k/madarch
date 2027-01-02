import assert from "node:assert/strict";
import { test } from "bun:test";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { graphStorage } from "../packages/contracts/graph/src/index.ts";
import { createMemoryGraphStorage } from "../plugins/storage/graph-memory/src/index.ts";

test("graph-memory event search matches Russian and domain text inside payload safeArgs and response", async () => {
  const kernel = createKernel({
    plugins: [createMemoryGraphStorage()],
    grants: { "graph-storage-memory": { read: [], provide: [graphStorage] } },
  });
  await kernel.start();
  try {
    await kernel.use(graphStorage, async (store) => {
      const scope = { graphId: "ws-mem-search", subject: "alice", revision: "1" };
      const committed = await store.transaction(scope, new AbortController().signal, (tx) =>
        tx.record("rec-1", "{}", [
          {
            id: "cli-req",
            workspaceId: scope.graphId,
            topic: "operation.receipt",
            summary: "graph.apply (committed)",
            occurredAt: "2027-01-01T12:00:00Z",
            payload: {
              operation: "graph.apply",
              mode: "write",
              outcome: "committed",
              safeArgs: { title: 'Согласование платежей поставщикам: Проект "Север"' },
            },
          },
          {
            id: "rollback-req",
            workspaceId: scope.graphId,
            topic: "operation.receipt",
            summary: "graph.apply (rolled_back)",
            occurredAt: "2027-01-01T12:01:00Z",
            payload: {
              operation: "graph.apply",
              mode: "write",
              outcome: "rolled_back",
              response: { kind: "validation", message: "Недостаточно оснований для домена Биллинг" },
            },
          },
        ]),
      );
      assert.equal(committed.outcome, "committed");
      const listEvents = store.listEvents;
      assert.ok(listEvents);
      const signal = new AbortController().signal;
      const byArgs = await listEvents(scope, { search: "платежей поставщикам" }, signal);
      assert.deepEqual(
        byArgs.items.map((item) => item.id),
        ["cli-req"],
      );
      const byQuotes = await listEvents(scope, { search: 'Проект "Север"' }, signal);
      assert.deepEqual(
        byQuotes.items.map((item) => item.id),
        ["cli-req"],
      );
      const byResponse = await listEvents(scope, { search: "домена биллинг" }, signal);
      assert.deepEqual(
        byResponse.items.map((item) => item.id),
        ["rollback-req"],
      );
      const noMatch = await listEvents(scope, { search: "отсутствующая-подстрока" }, signal);
      assert.equal(noMatch.items.length, 0);
    });
  } finally {
    await kernel.stop();
  }
});
