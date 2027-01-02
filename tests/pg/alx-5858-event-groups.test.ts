import assert from "node:assert/strict";
import { test } from "node:test";
import { withStorage } from "./pg-helpers.ts";

void test("PostgreSQL event log groups Changes by groupId, matches nested filters, paginates by group, and keeps All flat", async () => {
  await withStorage("pg-event-groups", 1, async (svc) => {
    const log = svc.eventLog;
    assert.ok(log);
    await log.initialize();
    const ws = `alx5858-${crypto.randomUUID()}`;
    const base = { workspaceId: ws, occurredAt: "2027-01-02T00:00:01.000Z", payload: {} };
    try {
      await log.append(undefined, [
        {
          ...base,
          id: "s1",
          topic: "entity.created",
          entityType: "statement",
          entityId: "st-1",
          summary: "ST-001-UNIQUE",
          groupId: "grp:test1",
        },
        {
          ...base,
          id: "e1",
          topic: "entity.created",
          entityType: "requirement",
          entityId: "req-1",
          summary: "FR-001",
          groupId: "grp:test1",
          primary: true,
        },
        {
          ...base,
          id: "l1",
          topic: "relation.created",
          entityType: "has-statement",
          entityId: "edge-1",
          summary: "has-statement",
          groupId: "grp:test1",
        },
        { ...base, id: "t1", topic: "entity.created", entityType: "task", entityId: "task-1", summary: "Task 1" },
        { ...base, id: "t2", topic: "entity.created", entityType: "task", entityId: "task-2", summary: "Task 2" },
      ]);
      const changes = await log.list({ workspaceId: ws, category: "changes", limit: 50 });
      assert.equal(changes.total, 3);
      const rep = changes.items.find((i) => i.id === "e1");
      assert.ok(rep);
      assert.equal(rep.primary, true);
      assert.deepEqual(
        rep.groupEvents?.map((m) => m.id),
        ["s1", "l1"],
      );

      // Search matching only a nested fact MUST still return the group with its primary objective
      const byNestedSearch = await log.list({
        workspaceId: ws,
        category: "changes",
        search: "ST-001-UNIQUE",
        limit: 50,
      });
      assert.equal(byNestedSearch.total, 1);
      assert.equal(byNestedSearch.items.length, 1);
      assert.equal(byNestedSearch.items[0]?.id, "e1");
      assert.deepEqual(
        byNestedSearch.items[0]?.groupEvents?.map((m) => m.id),
        ["s1", "l1"],
      );

      // Filter matching only a nested entityType MUST still return the group with its primary objective
      const byNestedType = await log.list({ workspaceId: ws, category: "changes", entityType: "statement", limit: 50 });
      assert.equal(byNestedType.total, 1);
      assert.equal(byNestedType.items.length, 1);
      assert.equal(byNestedType.items[0]?.id, "e1");

      const p1 = await log.list({ workspaceId: ws, category: "changes", limit: 2 });
      assert.equal(p1.total, 3);
      assert.equal(p1.items.length, 2);
      assert.ok(p1.cursor);
      const p2 = await log.list({ workspaceId: ws, category: "changes", limit: 2, cursor: p1.cursor });
      assert.equal(p2.items.length, 1);
      assert.equal(p2.items[0]?.id, "e1");

      const all = await log.list({ workspaceId: ws, category: "all", limit: 50 });
      assert.equal(all.total, 5);
      assert.ok(all.items.every((i) => !i.groupEvents));
      const detail = await log.list({ workspaceId: ws, id: "s1", category: "all", limit: 1 });
      assert.equal(detail.items.length, 1);
      assert.equal(detail.items[0]?.id, "s1");
      assert.equal(detail.items[0]?.groupEvents, undefined);
    } finally {
      await svc.transaction(new AbortController().signal, (tx) =>
        tx.query("DELETE FROM madarch_events WHERE workspace_id = $1", [ws]),
      );
    }
  });
});
