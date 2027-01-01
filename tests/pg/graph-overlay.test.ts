import { z } from "zod";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createKernel } from "../../packages/kernel/src/bootstrap.ts";
import {
  graphRow,
  graph,
  graphStorage,
  type Graph,
  type Scope,
  GRAPH_EVENTS,
} from "../../packages/contracts/graph/src/index.ts";
import { storage } from "../../packages/contracts/storage/src/index.ts";
import { createGraph } from "../../plugins/data/graph/src/index.ts";
import { createPostgres } from "../../plugins/storage/postgres/src/index.ts";
import { createPostgresGraphStorage } from "../../plugins/storage/graph/src/index.ts";
import { NO_ABORT, PG_URL } from "./pg-helpers.ts";

const GRANTS = {
  postgres: { read: [], provide: [storage] },
  "graph-storage-postgres": { read: [storage], provide: [graphStorage] },
  "system.graph": { read: [graphStorage], provide: [{ ...graph, extensions: GRAPH_EVENTS }] },
} as const;
const DIGEST = "b".repeat(64);
const field = (value: string, origin: "ai" | "manual") => ({
  lang: "ru",
  value,
  sourceVersion: 1,
  sourceDigest: DIGEST,
  status: "fresh",
  origin,
  updatedAt: "2026-01-01T00:00:00Z",
  sourceLang: "en",
});
const overlay = (id: string, r: number, f: Record<string, ReturnType<typeof field>>) => ({
  id,
  entityType: "document",
  overlay: { l: "ru", s: 1, r, f },
});

async function withGraph(fn: (svc: Graph) => Promise<void>): Promise<void> {
  const kernel = createKernel({
    plugins: [createPostgres({ connectionString: PG_URL }), createPostgresGraphStorage(), createGraph()],
    grants: GRANTS,
  });
  await kernel.start();
  try {
    await kernel.use(graph, fn);
  } finally {
    await kernel.stop();
  }
}

const applyOverlay = (svc: Graph, req: string, scope: Scope, cond: ReturnType<typeof overlay>) =>
  svc.apply(scope, req, [], NO_ABORT(), cond);

async function createDoc(svc: Graph, scope: Scope): Promise<void> {
  const created = await svc.apply(
    scope,
    "create",
    [{ kind: "node", value: { id: "doc-1", entityType: "document", version: 1, title: "Hello" } }],
    NO_ABORT(),
  );
  assert.deepEqual(created, { outcome: "committed" });
}

const overlayFact = z.object({
  kind: z.string(),
  value: z.object({ revision: z.number(), fields: z.record(z.string(), z.object({ origin: z.string() })) }),
});
const rollback = z.object({ outcome: z.literal("rolled_back") });

void test("postgresGraphStorage persists overlays atomically with partial merge and source isolation", async () => {
  const scope: Scope = { graphId: `overlay_pg_${String(Date.now())}`, subject: "alice", revision: "1" };
  await withGraph(async (svc) => {
    await createDoc(svc, scope);
    const first = await applyOverlay(svc, "ov-1", scope, overlay("doc-1", 0, { title: field("Привет", "manual") }));
    assert.equal(first.outcome, "committed");
    const second = await applyOverlay(svc, "ov-2", scope, overlay("doc-1", 1, { summary: field("Сводка", "ai") }));
    assert.equal(second.outcome, "committed");
    const explicit = await svc.read(scope, { ids: ["overlay:doc-1:ru"] }, NO_ABORT());
    const fact = overlayFact.parse(explicit.items[0]);
    assert.equal(fact.kind, "overlay");
    assert.equal(fact.value.revision, 2);
    assert.deepEqual(Object.keys(fact.value.fields).sort(), ["summary", "title"]);
    assert.equal(fact.value.fields["title"]?.origin, "manual");
    const general = await svc.read(scope, {}, NO_ABORT());
    assert.equal(general.items.length, 1);
    assert.equal(graphRow.parse(general.items[0]).kind, "node");
  });
  await withGraph(async (svc) => {
    const rows = await svc.read(scope, { ids: ["overlay:doc-1:ru"] }, NO_ABORT());
    assert.equal(rows.items.length, 1);
    assert.equal(graphRow.parse(rows.items[0]).kind, "overlay");
  });
});

void test("postgresGraphStorage rejects stale overlay revisions, source mismatch, and overlay revoke", async () => {
  const scope: Scope = { graphId: `overlay_pg_bad_${String(Date.now())}`, subject: "alice", revision: "1" };
  await withGraph(async (svc) => {
    await createDoc(svc, scope);
    await applyOverlay(svc, "ov-1", scope, overlay("doc-1", 0, { title: field("Привет", "manual") }));
    const stale = await applyOverlay(svc, "ov-stale", scope, overlay("doc-1", 0, {}));
    assert.equal(stale.conflict, "overlay");
    const wrongSource = await svc.apply(scope, "ov-source", [], NO_ABORT(), {
      ...overlay("doc-1", 1, {}),
      overlay: { l: "ru", s: 2, r: 1, f: {} },
    });
    assert.deepEqual(wrongSource, { outcome: "rolled_back", conflict: "source" });
    const revoke = [{ kind: "revoke", value: { id: "overlay:doc-1:ru", revokedAt: "2026-01-01T00:00:00Z" } }];
    await assert.rejects(
      svc.apply(scope, "bad-overlay", revoke, NO_ABORT()),
      (error) => rollback.safeParse(error).success,
    );
  });
});
