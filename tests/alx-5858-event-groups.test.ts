import assert from "node:assert/strict";
import { test } from "node:test";
import type { GraphStorage, Scope } from "../packages/contracts/graph/src/index.ts";
import type { PluginContext } from "../packages/plugin-api/src/index.ts";
import { atomicGraphStorage } from "../plugins/data/graph/src/atomic.ts";
import { createMemoryGraphStorage } from "../plugins/storage/graph-memory/src/index.ts";
import { decodeEventItem, groupFactsLabel } from "../plugins/page/logs/src/event-row.tsx";

const scope: Scope = {
  graphId: "ws-groups",
  subject: "alice",
  revision: "1",
  audit: {
    actor: { kind: "user", id: "alice", name: "Alice" },
    via: "web",
    effectivePrincipal: { id: "alice", revision: "1", scope: { permissions: ["graph.read", "graph.write"] } },
  },
};

function memoryStorage(): GraphStorage {
  let provided: GraphStorage | undefined;
  const plugin = createMemoryGraphStorage();
  const ctx = {
    provide(_token: unknown, value: GraphStorage) {
      provided = value;
    },
    get() {
      return undefined;
    },
    effect() {},
  } as unknown as PluginContext;
  void plugin.setup(ctx);
  assert.ok(provided, "memory storage should be provided");
  return provided;
}

const makeEvent = (id: string, topic: string, entityType: string, entityId: string, summary: string, at: string) => ({
  id,
  workspaceId: scope.graphId,
  topic,
  entityType,
  entityId,
  summary,
  payload: topic.startsWith("relation.") ? { fromId: "req-1", toId: "stmt-1", relationType: entityType } : {},
  occurredAt: at,
});

async function seedEvents(atomic: ReturnType<typeof atomicGraphStorage>["atomic"], storage: GraphStorage) {
  const sig = new AbortController().signal;
  const res = await atomic(
    scope,
    sig,
    async () => {
      await storage.transaction(scope, sig, async (tx) => {
        await tx.record("req-stmt-1", "ok", [
          makeEvent("req-stmt-1:0", "entity.created", "statement", "stmt-1", "ST-001", "2027-01-02T00:00:01.000Z"),
        ]);
        await tx.record("req-entity-1", "ok", [
          makeEvent("req-entity-1:0", "entity.created", "requirement", "req-1", "FR-001", "2027-01-02T00:00:02.000Z"),
        ]);
        await tx.record("req-link-1", "ok", [
          makeEvent(
            "req-link-1:0",
            "relation.created",
            "has-statement",
            "edge-1",
            "has-statement",
            "2027-01-02T00:00:03.000Z",
          ),
        ]);
      });
    },
    { key: "k-1", intent: "i-1", dryRun: false, primaryRequestId: "req-entity-1" },
  );
  assert.equal(res.outcome, "committed");
}

async function seedRollbackAndMulti(atomic: ReturnType<typeof atomicGraphStorage>["atomic"], storage: GraphStorage) {
  const sig = new AbortController().signal;
  const rolled = await atomic(
    scope,
    sig,
    async () => {
      await storage.transaction(scope, sig, async (tx) => {
        await tx.record("req-fail-1", "ok", [
          makeEvent("req-fail-1:0", "entity.created", "task", "task-fail", "Rollback", "2027-01-02T00:00:04.000Z"),
        ]);
      });
      throw new Error("boom");
    },
    { key: "k-rollback", intent: "i-rb", dryRun: false, primaryRequestId: "req-fail-1" },
  );
  assert.equal(rolled.outcome, "rolled_back");
  await atomic(
    scope,
    sig,
    async () => {
      await storage.transaction(scope, sig, async (tx) => {
        await tx.record("req-indep-1", "ok", [
          makeEvent("req-indep-1:0", "entity.created", "task", "task-a", "Task A", "2027-01-02T00:00:05.000Z"),
        ]);
        await tx.record("req-indep-2", "ok", [
          makeEvent("req-indep-2:0", "entity.created", "task", "task-b", "Task B", "2027-01-02T00:00:05.000Z"),
        ]);
      });
    },
    { key: "k-multi", intent: "i-multi", dryRun: false },
  );
}

void test("atomicGraphStorage groups single-objective writes, keeps flat audit, and skips rollback", async () => {
  const { atomic, storage } = atomicGraphStorage(memoryStorage());
  const sig = new AbortController().signal;
  await seedEvents(atomic, storage);
  await seedRollbackAndMulti(atomic, storage);
  const list = storage.listEvents?.bind(storage);
  assert.ok(list, "listEvents should exist");

  const changes = await list(scope, { category: "changes", limit: 50 }, sig);
  assert.equal(changes.total, 3);
  const grouped = changes.items.find((e) => e.entityId === "req-1");
  assert.ok(grouped);
  assert.ok(grouped.groupId?.startsWith("grp:"));
  assert.equal(grouped.primary, true);
  assert.deepEqual(
    grouped.groupEvents?.map((e) => e.id),
    ["req-stmt-1:0", "req-link-1:0"],
  );
  assert.equal(changes.items.find((e) => e.entityId === "task-a")?.groupId, undefined);
  assert.equal(changes.items.find((e) => e.entityId === "task-b")?.groupId, undefined);

  const byNestedSearch = await list(scope, { category: "changes", search: "ST-001", limit: 50 }, sig);
  assert.equal(byNestedSearch.total, 1);
  assert.equal(byNestedSearch.items[0]?.entityId, "req-1");
  const byNestedType = await list(scope, { category: "changes", entityType: "statement", limit: 50 }, sig);
  assert.equal(byNestedType.total, 1);
  assert.equal(byNestedType.items[0]?.entityId, "req-1");

  const page1 = await list(scope, { category: "changes", limit: 2 }, sig);
  assert.ok(page1.cursor);
  const page2 = await list(scope, { category: "changes", limit: 2, cursor: page1.cursor }, sig);
  assert.equal(page2.items.length, 1);
  assert.equal(page2.items[0]?.entityId, "req-1");

  const all = await list(scope, { category: "all", limit: 50 }, sig);
  assert.equal(all.total, 5);
  assert.ok(all.items.every((e) => !e.groupEvents));
  assert.equal(
    all.items.some((e) => e.entityId === "task-fail"),
    false,
  );
});

void test("decodeEventItem preserves group metadata and nested facts", () => {
  const decoded = decodeEventItem({
    seq: 10,
    id: "req-1:0",
    topic: "entity.created",
    occurredAt: "2027-01-02T00:00:02.000Z",
    groupId: "grp:abc",
    primary: true,
    groupEvents: [
      { seq: 9, id: "stmt-1:0", topic: "entity.created", occurredAt: "2027-01-02T00:00:01.000Z" },
      { seq: 11, id: "link-1:0", topic: "relation.created", occurredAt: "2027-01-02T00:00:03.000Z" },
    ],
  });
  assert.ok(decoded);
  assert.equal(decoded.groupId, "grp:abc");
  assert.equal(decoded.primary, true);
  assert.equal(decoded.groupEvents?.length, 2);
});

void test("groupFactsLabel formats fact counts cleanly", () => {
  assert.match(groupFactsLabel(1), /^1 /);
  assert.match(groupFactsLabel(3), /^3 /);
  assert.match(groupFactsLabel(5), /^5 /);
});
