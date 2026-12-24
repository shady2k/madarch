import assert from "node:assert/strict";
import { test } from "bun:test";
import type { RelationScope, RowsResult } from "../packages/contracts/object/src/index.ts";
import { parseTarget, targetHref } from "../packages/contracts/ui/src/index.ts";
import { operations } from "../packages/contracts/operations/src/index.ts";
import { createMemoryGraphStorage } from "../plugins/storage/graph-memory/src/index.ts";
import { bootEnv, createNode } from "./collection-query-harness.ts";

const ACTIVE_OR_EMPTY = {
  op: "or",
  items: [
    { op: "eq", field: "status", value: "in_progress" },
    { op: "is-empty", field: "status" },
  ],
};

test("isolated plugin startup exposes objectRole metadata", async () => {
  const env = await bootEnv();
  try {
    const descs = await env.kernel.use(operations, (api) => api.describeAll?.() ?? []);
    assert.equal(descs.find((d) => d.name === "data-collection.rows")?.objectRole, "rows");
    assert.equal(descs.find((d) => d.name === "data-query.rows")?.objectRole, "rows");
    assert.equal(descs.find((d) => d.name === "saved-view.list-for-source")?.objectRole, "views");
    assert.equal(descs.find((d) => d.name === "saved-view.save")?.objectRole, "save-view");
  } finally {
    await env.stop();
  }
});

async function seedMilestones(env: Awaited<ReturnType<typeof bootEnv>>) {
  const m1 = await createNode(env, "milestone", { identifier: "M1", name: "Milestone 1" });
  const m2 = await createNode(env, "milestone", { identifier: "M2", name: "Milestone 2" });
  const t1 = await createNode(env, "task", { title: "Alpha active", status: "in_progress", priority: "high" });
  const t2 = await createNode(env, "task", { title: "Beta done", status: "done", priority: "low" });
  const t3 = await createNode(env, "task", { title: "Gamma other", status: "in_progress", priority: "high" });
  await env.call("task.relation.link", { requestId: env.req(), relationType: "partOf", fromId: t1, toId: m1 });
  await env.call("task.relation.link", { requestId: env.req(), relationType: "partOf", fromId: t2, toId: m1 });
  await env.call("task.relation.link", { requestId: env.req(), relationType: "partOf", fromId: t3, toId: m2 });
  const qId = await createNode(env, "data-query", {
    slug: "ms:active-tasks",
    title: "Active milestone tasks",
    sourceOperation: "task.list",
    sourceKind: "task",
    requiredParentRelation: "partOf",
    requiredParentKind: "milestone",
    filterJson: JSON.stringify(ACTIVE_OR_EMPTY),
  });
  return { m1, t1, qId };
}

test("milestone scoped query filters by partOf + status OR empty, refuses unscoped, and embeds via block", async () => {
  const env = await bootEnv();
  try {
    const { m1, t1, qId } = await seedMilestones(env);
    await assert.rejects(() => env.call("data-query.rows", { id: qId }), /Operation failed/);
    const rowsRes = await env.call<RowsResult>("data-query.rows", {
      id: qId,
      contextRef: { entityKind: "milestone", id: m1 },
    });
    assert.equal(rowsRes.format, "row-set");
    assert.equal(rowsRes.total, 1);
    assert.equal(rowsRes.rows[0]?.["id"], t1);
    const blkId = await createNode(env, "block", {
      name: "ms-tasks-embed",
      title: "Tasks",
      embedSourceKind: "view.query",
      embedSourceId: qId,
    });
    await env.call("block.relation.link", { requestId: env.req(), relationType: "has-block", fromId: m1, toId: blkId });
    const listed = await env.call<{ items: readonly { kind: string; ref?: { source: { id: string } } }[] }>(
      "block.list-by-owner",
      { owner: { entityKind: "milestone", id: m1 } },
    );
    const first = listed.items[0];
    assert.ok(first?.ref);
    assert.equal(first.kind, "embed");
    assert.equal(first.ref.source.id, qId);
  } finally {
    await env.stop();
  }
});

test("standalone query pagination/sort reversal and idempotent defaults", async () => {
  const env = await bootEnv();
  try {
    for (const title of ["A-task", "B-task", "C-task"])
      await createNode(env, "task", { title, status: "todo", priority: "low" });
    const qId = await createNode(env, "data-query", {
      slug: "all:tasks",
      title: "All",
      sourceOperation: "task.list",
      sourceKind: "task",
    });
    const asc = await env.call<RowsResult>("data-query.rows", {
      id: qId,
      offset: 0,
      limit: 2,
      settings: { sort: { field: "title", direction: "asc" } },
    });
    assert.equal(asc.total, 3);
    assert.equal(asc.rows[0]?.["title"], "A-task");
    const desc = await env.call<RowsResult>("data-query.rows", {
      id: qId,
      offset: 0,
      limit: 2,
      settings: { sort: { field: "title", direction: "desc" } },
    });
    assert.equal(desc.rows[0]?.["title"], "C-task");
    const d1 = await env.call<{ queries: readonly { created: boolean }[] }>("data-query.ensure-defaults", {
      space: "ws",
    });
    assert.ok(d1.queries.some((q) => q.created));
    const d2 = await env.call<{ queries: readonly { created: boolean }[] }>("data-query.ensure-defaults", {
      space: "ws",
    });
    assert.ok(d2.queries.every((q) => !q.created));
    await assert.rejects(env.call("data-query.ensure-defaults", { space: "ws", unexpected: true }), /Invalid input/);
  } finally {
    await env.stop();
  }
});

test("saved-view optimistic concurrency rejects stale version", async () => {
  const env = await bootEnv();
  try {
    const qId = await createNode(env, "data-query", {
      slug: "all:tasks",
      title: "All",
      sourceOperation: "task.list",
      sourceKind: "task",
    });
    const source = { entityKind: "view.query", id: qId };
    const saved = await env.call<{ view: { ref: { id: string }; version: number }; created: boolean }>(
      "saved-view.save",
      {
        source,
        title: "Compact board",
        settings: { display: "board", density: "compact", columns: ["title", "status"] },
      },
    );
    assert.equal(saved.created, true);
    const updated = await env.call<{ view: { version: number } }>("saved-view.save", {
      source,
      id: saved.view.ref.id,
      title: "Compact board v2",
      expectedVersion: 1,
      settings: { display: "board", density: "compact", columns: ["status", "title"] },
    });
    assert.equal(updated.view.version, 2);
    const stale = { source, id: saved.view.ref.id, title: "Stale", expectedVersion: 1, settings: { display: "table" } };
    await assert.rejects(() => env.call("saved-view.save", stale), /Operation failed/);
  } finally {
    await env.stop();
  }
});

test("data-query.rows enforces source read permission when access is revoked", async () => {
  const storage = createMemoryGraphStorage();
  const env = await bootEnv(undefined, "alice", storage);
  try {
    const qId = await createNode(env, "data-query", {
      slug: "all:tasks",
      title: "All",
      sourceOperation: "task.list",
      sourceKind: "task",
    });
    const restricted = await bootEnv(["data-query.read", "saved-view.read"], "bob", storage);
    try {
      await assert.rejects(() => restricted.call("data-query.rows", { id: qId }), /Operation failed/);
    } finally {
      await restricted.stop();
    }
  } finally {
    await env.stop();
  }
});

type TestEnv = Awaited<ReturnType<typeof bootEnv>>;

async function seedAroundGroup(env: TestEnv) {
  const origin = await createNode(env, "milestone", { identifier: "Scope", name: "Scope" });
  const other = await createNode(env, "milestone", { identifier: "Other", name: "Other" });
  const linked: string[] = [];
  for (let i = 0; i < 205; i++) {
    const id = await createNode(env, "task", { title: `File ${String(i).padStart(3, "0")}` });
    await env.call("task.relation.link", { requestId: env.req(), relationType: "partOf", fromId: id, toId: origin });
    linked.push(id);
  }
  const unrelated = await createNode(env, "task", { title: "Scope is present in this unrelated title" });
  await env.call("task.relation.link", {
    requestId: env.req(),
    relationType: "partOf",
    fromId: unrelated,
    toId: other,
  });
  const removed = linked.shift();
  await env.call("task.relation.unlink", {
    requestId: env.req(),
    relationType: "partOf",
    fromId: removed,
    toId: origin,
  });
  return { origin, linked };
}

async function assertScopedPages(
  env: TestEnv,
  operation: string,
  viewId: string,
  relationScope: RelationScope,
  linked: string[],
) {
  const input = { relationScope, settings: { sort: { field: "title", direction: "asc" } }, limit: 200 };
  const first = await env.call<RowsResult>(operation, { id: viewId, ...input });
  const last = await env.call<RowsResult>(operation, { id: viewId, ...input, offset: 200 });
  assert.equal(first.total, 204);
  assert.deepEqual(
    [...first.rows, ...last.rows].map((row) => row["id"]),
    linked,
  );
  const wrongDirection = await env.call<RowsResult>(operation, {
    id: viewId,
    relationScope: { ...relationScope, direction: "out" },
  });
  assert.equal(wrongDirection.total, 0);
  await assert.rejects(
    () =>
      env.call(operation, {
        id: viewId,
        relationScope: { ...relationScope, origin: { ...relationScope.origin, id: "missing" } },
      }),
    /Operation failed/,
  );
}

test("group navigation filters by active edge, direction and origin before paging past 200", async () => {
  const env = await bootEnv();
  try {
    const { origin, linked } = await seedAroundGroup(env);
    const id = await createNode(env, "data-query", {
      slug: "scope:tasks",
      title: "All tasks",
      sourceOperation: "task.list",
      sourceKind: "task",
    });
    const col = await createNode(env, "data-collection", {
      slug: "scope:collection",
      name: "Tasks",
      sourceOperation: "task.list",
      sourceKind: "task",
    });
    const route = parseTarget(
      targetHref({
        kind: "object",
        ref: { entityKind: "view.query", id },
        relationScope: {
          origin: { entityKind: "milestone", id: origin },
          key: "partOf",
          direction: "in",
        },
      }),
    );
    assert.ok(route?.kind === "object" && route.relationScope);
    const relationScope = route.relationScope;
    for (const [operation, viewId] of [
      ["data-query.rows", id],
      ["data-collection.rows", col],
    ] as const) {
      await assertScopedPages(env, operation, viewId, relationScope, linked);
    }
  } finally {
    await env.stop();
  }
});
