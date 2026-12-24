import assert from "node:assert/strict";
import { test } from "node:test";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { graph, graphStorage, type Graph, type Scope, GRAPH_EVENTS } from "../packages/contracts/graph/src/index.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { createMemoryGraphStorage } from "../plugins/storage/graph-memory/src/index.ts";

const NO_ABORT = () => new AbortController().signal;
const scope: Scope = { graphId: "overlay-ws", subject: "alice", revision: "1" };
const DIGEST = "a".repeat(64);

async function withGraph(fn: (svc: Graph) => Promise<void>): Promise<void> {
  const kernel = createKernel({
    plugins: [createMemoryGraphStorage(), createGraph()],
    grants: {
      "graph-storage-memory": { read: [], provide: [graphStorage] },
      "system.graph": { read: [graphStorage], provide: [{ ...graph, extensions: GRAPH_EVENTS }] },
    },
  });
  await kernel.start();
  try {
    await kernel.use(graph, fn);
  } finally {
    await kernel.stop();
  }
}

const nodeChange = (id: string, version = 1) => ({
  kind: "node",
  value: { id, entityType: "document", version, title: "Hello" },
});

const field = (value: string, origin: "ai" | "manual", sourceVersion = 1) => ({
  lang: "ru",
  value,
  sourceVersion,
  sourceDigest: DIGEST,
  status: "fresh",
  origin,
  updatedAt: "2026-01-01T00:00:00Z",
  sourceLang: "en",
});

const overlayCondition = (id: string, r: number, f: Record<string, unknown>, l = "ru", s = 1) => ({
  id,
  entityType: "document",
  overlay: { l, s, r, f },
});

const applyOverlay = (svc: Graph, req: string, cond: ReturnType<typeof overlayCondition>) =>
  svc.apply(scope, req, [], NO_ABORT(), cond);
const overlayFact = (value: unknown) => {
  const fact = value as { kind?: unknown; value?: Record<string, unknown> };
  assert.equal(fact.kind, "overlay");
  return fact.value as Record<string, unknown>;
};

void test("overlay writes merge partial fields under the graph lock and expose only explicit overlay ids", async () => {
  await withGraph(async (svc) => {
    assert.deepEqual(await svc.apply(scope, "create-1", [nodeChange("doc-1")], NO_ABORT()), {
      outcome: "committed",
    });
    const first = await svc.apply(
      scope,
      "ov-1",
      [],
      NO_ABORT(),
      overlayCondition("doc-1", 0, { title: field("Привет", "manual") }),
    );
    assert.equal(first.outcome, "committed");
    assert.equal((first.value?.entity as { revision: number }).revision, 1);
    const second = await svc.apply(
      scope,
      "ov-2",
      [],
      NO_ABORT(),
      overlayCondition("doc-1", 1, { summary: field("Сводка", "ai") }),
    );
    assert.equal(second.outcome, "committed");
    assert.equal((second.value?.entity as { revision: number }).revision, 2);

    const explicit = await svc.read(scope, { ids: ["overlay:doc-1:ru"] }, NO_ABORT());
    assert.equal(explicit.items.length, 1);
    const facts = explicit.items.map((item) => item as { kind?: unknown; value?: Record<string, unknown> });
    assert.equal(facts[0]?.kind, "overlay");
    const fields = (facts[0] as { value: { fields: Record<string, Record<string, unknown>> } }).value.fields;
    assert.deepEqual(Object.keys(fields).sort(), ["summary", "title"]);
    assert.equal(fields["title"]?.["origin"], "manual");
    assert.equal(fields["summary"]?.["value"], "Сводка");

    const general = await svc.read(scope, {}, NO_ABORT());
    assert.equal(general.items.length, 1);
    assert.equal((general.items[0] as { kind?: unknown }).kind, "node");
  });
});

void test("overlay writes reject source, overlay, and request conflicts without partial updates", async () => {
  await withGraph(async (svc) => {
    await svc.apply(scope, "create-2", [nodeChange("doc-2")], NO_ABORT());
    await svc.apply(scope, "ov-a", [], NO_ABORT(), overlayCondition("doc-2", 0, { title: field("Привет", "manual") }));

    const sourceCond = overlayCondition("doc-2", 1, { summary: field("X", "ai") }, "ru", 2);
    assert.deepEqual(await applyOverlay(svc, "ov-bad-source", sourceCond), {
      outcome: "rolled_back",
      conflict: "source",
    });
    const wrongType = { ...overlayCondition("doc-2", 1, {}), entityType: "task" };
    assert.deepEqual(await applyOverlay(svc, "ov-wrong-type", wrongType), {
      outcome: "rolled_back",
      conflict: "source",
    });

    const revisionConflict = await applyOverlay(
      svc,
      "ov-bad-rev",
      overlayCondition("doc-2", 0, { summary: field("X", "ai") }),
    );
    assert.equal(revisionConflict.outcome, "rolled_back");
    assert.equal(revisionConflict.conflict, "overlay");
    const current = overlayFact((await svc.read(scope, { ids: ["overlay:doc-2:ru"] }, NO_ABORT())).items[0]);
    assert.equal(current["revision"], 1);
    assert.deepEqual(Object.keys(current["fields"] as object), ["title"]);

    const conflictCond = overlayCondition("doc-2", 0, { title: field("Other", "manual") });
    await assert.rejects(applyOverlay(svc, "ov-a", conflictCond), (error: unknown) => {
      const wrapped = error as Error & { outcome?: unknown };
      return wrapped.outcome === "rolled_back" && /request conflict/.test(wrapped.message);
    });
  });
});

void test("overlay writes are idempotent per requestId and reject overlay support/revoke changes", async () => {
  await withGraph(async (svc) => {
    await svc.apply(scope, "create-3", [nodeChange("doc-3")], NO_ABORT());
    const condition = overlayCondition("doc-3", 0, { title: field("Привет", "manual") });
    const first = await svc.apply(scope, "ov-idem", [], NO_ABORT(), condition);
    assert.equal(first.outcome, "committed");
    const replay = await svc.apply(scope, "ov-idem", [], NO_ABORT(), condition);
    assert.deepEqual(replay, first);
    const after = await svc.read(scope, { ids: ["overlay:doc-3:ru"] }, NO_ABORT());
    assert.equal(after.items.length, 1);
    assert.equal(overlayFact(after.items[0])["revision"], 1);

    const badChanges = [
      {
        kind: "support",
        value: { id: "overlay:doc-3:ru", fact: { kind: "node", value: {} }, validFrom: "2026-01-01T00:00:00Z" },
      },
      { kind: "revoke", value: { id: "overlay:doc-3:ru", revokedAt: "2026-01-01T00:00:00Z" } },
      {
        kind: "support",
        value: { id: "j-x", fact: { kind: "overlay", value: {} }, validFrom: "2026-01-01T00:00:00Z" },
      },
    ];
    for (const [i, change] of badChanges.entries()) {
      await assert.rejects(
        svc.apply(scope, `bad-overlay-${String(i)}`, [change], NO_ABORT()),
        (error: unknown) => error instanceof Error && (error as { outcome?: unknown }).outcome === "rolled_back",
      );
    }
  });
});

void test("deleting the source node makes overlay writes conflict on source", async () => {
  await withGraph(async (svc) => {
    await svc.apply(scope, "create-4", [nodeChange("doc-4")], NO_ABORT());
    await svc.apply(
      scope,
      "delete-4",
      [{ kind: "revoke", value: { id: "node:doc-4", revokedAt: "2026-02-01T00:00:00Z" } }],
      NO_ABORT(),
    );
    const deleted = await svc.apply(
      scope,
      "ov-deleted",
      [],
      NO_ABORT(),
      overlayCondition("doc-4", 0, { title: field("X", "ai") }),
    );
    assert.deepEqual(deleted, { outcome: "rolled_back", conflict: "source" });
  });
});
