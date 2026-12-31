import { MigrationChecksumMismatchError } from "../../packages/contracts/storage/src/index.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createKernel } from "../../packages/kernel/src/bootstrap.ts";
import {
  graph,
  graphStorage,
  type Graph,
  type GraphValue,
  type Scope,
  GRAPH_EVENTS,
} from "../../packages/contracts/graph/src/index.ts";
import { storage, type Storage } from "../../packages/contracts/storage/src/index.ts";
import { createGraph } from "../../plugins/data/graph/src/index.ts";
import { createPostgres } from "../../plugins/storage/postgres/src/index.ts";
import { createPostgresGraphStorage } from "../../plugins/storage/graph/src/index.ts";
import { NO_ABORT, PG_URL, startCommitProxy, withStorage } from "./pg-helpers.ts";

const GRANTS = {
  postgres: { read: [], provide: [storage] },
  "graph-storage-postgres": { read: [storage], provide: [graphStorage] },
  "system.graph": { read: [graphStorage], provide: [{ ...graph, extensions: GRAPH_EVENTS }] },
} as const;

async function withGraph<T>(appName: string, max: number, fn: (g: Graph) => Promise<T>, url = PG_URL): Promise<T> {
  const kernel = createKernel({
    plugins: [
      createPostgres({ connectionString: url, max, applicationName: appName }),
      createPostgresGraphStorage(),
      createGraph(),
    ],
    grants: GRANTS,
  });
  await kernel.start();
  try {
    return await kernel.use(graph, fn);
  } finally {
    await kernel.stop();
  }
}

const scope = (graphId: string): Scope => ({ graphId, subject: "alice", revision: "1" });
const support = (id: string, fact: GraphValue, validFrom = "2026-01-01T00:00:00Z") => ({
  kind: "support",
  value: { id, fact, validFrom },
});

void test("PostgreSQL graph transactions propagate only tagged rollback errors", async () => {
  const kernel = createKernel({
    plugins: [createPostgres({ connectionString: PG_URL, max: 1 }), createPostgresGraphStorage()],
    grants: GRANTS,
  });
  await kernel.start();
  try {
    await kernel.use(graphStorage, async (svc) => {
      const sc = scope(crypto.randomUUID());
      const tagged = Object.assign(new Error("Graph write rejected"), { outcome: "rolled_back" });
      const plain = new Error("Generic failure");
      const uncertain = Object.assign(new Error("Commit not confirmed"), { outcome: "unknown" });
      const fail = (error: Error) => svc.transaction(sc, NO_ABORT(), () => Promise.reject(error));
      await assert.rejects(fail(tagged), (error) => error === tagged);
      for (const error of [plain, uncertain]) assert.deepEqual(await fail(error), { outcome: "rolled_back" });
    });
  } finally {
    await kernel.stop();
  }
});

void test("PostgreSQL node paging binds filters and retains the total on an empty page", async () => {
  const kernel = createKernel({
    plugins: [createPostgres({ connectionString: PG_URL, max: 1 }), createPostgresGraphStorage()],
    grants: GRANTS,
  });
  await kernel.start();
  try {
    await kernel.use(graphStorage, async (svc) => {
      const sc = scope(crypto.randomUUID());
      const signal = NO_ABORT();
      const row = (id: string, label: string) =>
        support(`node:${id}`, { kind: "node", value: { id, entityType: "item", label, enabled: true } }).value;
      const seeded = await svc.transaction(sc, signal, (tx) => tx.upsert([row("a", "O'Reilly"), row("b", "other")]));
      assert.equal(seeded.outcome, "committed");
      if (!svc.readNodePage) throw new Error("Expected PostgreSQL node paging");
      const at = Date.parse("2026-02-01T00:00:00Z");
      const query = { nodeType: "item", where: { enabled: true, label: "O'Reilly" }, offset: 0, limit: 1 };
      assert.deepEqual(await svc.readNodePage(sc, query, at, signal), { total: 1, items: [row("a", "O'Reilly")] });
      assert.deepEqual(await svc.readNodePage(sc, { ...query, offset: 1 }, at, signal), { total: 1, items: [] });
    });
  } finally {
    await kernel.stop();
  }
});

void test("Postgres node pages advance through 30,000 rows in under 150 ms per page", async () => {
  const sc = scope(`paging_${crypto.randomUUID()}`);
  await withGraph("graph_page", 2, async (g) => {
    await withStorage("graph_seed", 1, async (store) => {
      const result = await store.transaction(NO_ABORT(), async (tx) => {
        await tx.query(
          `INSERT INTO madarch_graph_justifications (graph_id, id, fact, valid_from)
          SELECT $1, 'node:' || lpad(i::text, 5, '0'),
            jsonb_build_object('kind', 'node', 'value', jsonb_build_object('entityType', 'test', 'id', i)),
            '2026-01-01T00:00:00Z' FROM generate_series(1, 30000) AS i`,
          [sc.graphId],
        );
      });
      assert.equal(result.outcome, "committed");
    });
    const query = { nodeType: "test", limit: 25, includeJustifications: true };
    let cursor: string | undefined;
    for (let step = 0; step < 4; step++) {
      const start = performance.now();
      const page = await g.read(sc, { ...query, ...(cursor ? { cursor } : {}) }, NO_ABORT());
      const elapsed = performance.now() - start;
      assert.ok(elapsed < 150, `page ${step + 1}: ${elapsed.toFixed(2)} ms`);
      assert.equal(page.items.length, 25);
      assert.equal((page.items[0] as { id: string }).id, `node:${String(step * 25 + 1).padStart(5, "0")}`);
      assert.ok(page.cursor);
      cursor = page.cursor;
      console.info(`Graph page ${step + 1}: ${elapsed.toFixed(2)} ms`);
    }
  });
});

void test("postgresGraphStorage persists justifications, supports asOf, isolates graphId, and rolls back errors", async () => {
  const suffix = String(Date.now());
  const [g1, g2] = [scope(`g1_${suffix}`), scope(`g2_${suffix}`)];
  await withGraph("madarch_gs_rw", 2, async (svc) => {
    const r1 = await svc.apply(g1, "req-1", [support("j1", { title: "A" }, "2026-01-01T00:00:00Z")], NO_ABORT());
    assert.deepEqual(r1, { outcome: "committed" });
    const r2 = await svc.apply(g2, "req-1", [support("j1", { title: "B" }, "2026-01-01T00:00:00Z")], NO_ABORT());
    assert.deepEqual(r2, { outcome: "committed" });
    const rev = await svc.apply(
      g1,
      "req-2",
      [{ kind: "revoke", value: { id: "j1", revokedAt: "2026-02-01T00:00:00Z" } }],
      NO_ABORT(),
    );
    assert.deepEqual(rev, { outcome: "committed" });
    const past = await svc.read(g1, { asOf: "2026-01-15T00:00:00Z" }, NO_ABORT());
    assert.equal(past.items.length, 1);
    const after = await svc.read(g1, { asOf: "2026-03-01T00:00:00Z" }, NO_ABORT());
    assert.equal(after.items.length, 0);
    const other = await svc.read(g2, { asOf: "2026-03-01T00:00:00Z" }, NO_ABORT());
    assert.equal(other.items.length, 1);
    await assert.rejects(svc.apply(g1, "req-bad", [support("j2", "ok"), support("j1", "dup")], NO_ABORT()), {
      name: "Error",
      outcome: "rolled_back",
    });
    const afterBad = await svc.read(g1, { asOf: "2026-01-15T00:00:00Z" }, NO_ABORT());
    assert.equal(afterBad.items.length, 1);
  });
});

void test("postgresGraphStorage handles unknown commit, idempotent retry, conflict, and concurrent writes", async () => {
  const gScope = scope(`g_unk_${String(Date.now())}`);
  const proxy = await startCommitProxy("drop", undefined, false);
  try {
    await withGraph(
      "madarch_gs_unk",
      1,
      async (svc) => {
        proxy.arm();
        const res = await svc.apply(gScope, "req-unk", [support("j1", { v: 1 })], NO_ABORT());
        assert.deepEqual(res, { outcome: "unknown" });
      },
      proxy.url,
    );
  } finally {
    await proxy.close();
  }
  await withGraph("madarch_gs_retry", 4, async (svc) => {
    const retry = await svc.apply(gScope, "req-unk", [support("j1", { v: 1 })], NO_ABORT());
    assert.deepEqual(retry, { outcome: "committed" });
    await assert.rejects(svc.apply(gScope, "req-unk", [support("j1", { v: 2 })], NO_ABORT()), {
      name: "Error",
      outcome: "rolled_back",
    });
    const concurrent = await Promise.all(
      [1, 2, 3, 4].map((n) => svc.apply(gScope, `conc-${String(n)}`, [support(`c${String(n)}`, n)], NO_ABORT())),
    );
    for (const out of concurrent) assert.deepEqual(out, { outcome: "committed" });
    const page = await svc.read(gScope, { asOf: "2026-06-01T00:00:00Z" }, NO_ABORT());
    assert.equal(page.items.length, 5);
  });
});

void test("postgresGraphStorage fails startup cleanly on migration checksum mismatch", async () => {
  await withGraph("madarch_gs_init", 1, () => Promise.resolve());
  await withStorage("madarch_gs_tamper", 1, async (svc) => {
    const res = await svc.transaction(NO_ABORT(), async (tx) => {
      await tx.query("UPDATE madarch_migrations SET checksum = $1 WHERE id = $2", [
        "sha256:tampered",
        "graph.v1.schema.1",
      ]);
    });
    assert.equal(res.outcome, "committed");
  });
  const kernel = createKernel({
    plugins: [createPostgres({ connectionString: PG_URL, max: 1 }), createPostgresGraphStorage(), createGraph()],
    grants: GRANTS,
  });
  try {
    await assert.rejects(kernel.start(), (error) => {
      assert.ok(error instanceof MigrationChecksumMismatchError);
      assert.equal(error.code, "MIGRATION_CHECKSUM_MISMATCH");
      assert.equal(error.migrationId, "graph.v1.schema.1");
      return true;
    });
  } finally {
    await kernel.stop();
    await withStorage("madarch_gs_restore", 1, async (svc) => {
      await svc.transaction(NO_ABORT(), async (tx) => {
        await tx.query("UPDATE madarch_migrations SET checksum = $1 WHERE id = $2", [
          "sha256:graph-v1-justifications-receipts-1",
          "graph.v1.schema.1",
        ]);
      });
    });
  }
});

void test("conditional PostgreSQL writes serialize and replay a committed result after another edit", async () => {
  const sc = scope(`versioned_${crypto.randomUUID()}`);
  const write = (title: string, version: number) => [{ kind: "node", value: { id: "edit", title, version } }];
  const guard = (title: string, expectedVersion: number) => ({
    id: "edit",
    expectedVersion,
    observedVersion: expectedVersion,
    patch: { title },
  });
  await withGraph("madarch_gs_versioned", 2, async (svc) => {
    await svc.apply(sc, "seed", write("Original", 1), NO_ABORT());
    const results = await Promise.all(
      ["Draft", "Other"].map((title) => svc.apply(sc, title, write(title, 2), NO_ABORT(), guard(title, 1))),
    );
    assert.equal(results.filter((res) => res.outcome === "committed").length, 1);
    assert.deepEqual(
      results.find((res) => res.outcome !== "committed"),
      { outcome: "rolled_back", conflict: "version" },
    );
    await svc.apply(sc, "later", write("Later", 3), NO_ABORT());
    const winner = results[0]?.outcome === "committed" ? "Draft" : "Other";
    const replay = await svc.apply(sc, winner, [], NO_ABORT(), { ...guard(winner, 1), observedVersion: 3 });
    assert.deepEqual(
      replay,
      results.find((res) => res.outcome === "committed"),
    );
    const { items } = await svc.read(sc, { ids: ["node:edit"] }, NO_ABORT());
    assert.deepEqual(items, write("Later", 3));
  });
});

void test("conditional PostgreSQL receipt survives a lost COMMIT reply and a later edit", async () => {
  const sc = scope(`versioned_lost_${crypto.randomUUID()}`);
  const node = (title: string, version: number) => ({ kind: "node", value: { id: "edit", title, version } });
  const guard = { id: "edit", expectedVersion: 1, observedVersion: 1, patch: { title: "Draft" } };
  const proxy = await startCommitProxy("drop", undefined, false);
  try {
    await withGraph(
      "madarch_gs_versioned_lost",
      1,
      async (svc) => {
        await svc.apply(sc, "seed", [node("Original", 1)], NO_ABORT());
        proxy.arm();
        assert.deepEqual(await svc.apply(sc, "edit", [node("Draft", 2)], NO_ABORT(), guard), { outcome: "unknown" });
      },
      proxy.url,
    );
  } finally {
    await proxy.close();
  }
  await withGraph("madarch_gs_versioned_replay", 1, async (svc) => {
    await svc.apply(sc, "later", [node("Other", 3)], NO_ABORT());
    const replay = await svc.apply(sc, "edit", [], NO_ABORT(), { ...guard, observedVersion: 3 });
    assert.deepEqual(replay, { outcome: "committed", value: { entity: node("Draft", 2).value } });
    assert.deepEqual((await svc.read(sc, { ids: ["node:edit"] }, NO_ABORT())).items, [node("Other", 3)]);
  });
});

void test("a conditional request ID cannot replay a receipt for a different intent or subject", () =>
  withGraph("madarch_gs_receipt_intent", 1, async (svc) => {
    const sc = scope(`versioned_intent_${crypto.randomUUID()}`);
    const target = { kind: "node", value: { id: "edit", title: "Original", version: 1 } };
    const replacement = { kind: "node", value: { ...target.value, title: "Draft", version: 2 } };
    const guard = { id: "edit", expectedVersion: 1, observedVersion: 1, patch: { title: "Draft" } };
    await svc.apply(sc, "seed", [target], NO_ABORT());
    const accepted = await svc.apply(sc, "edit", [replacement], NO_ABORT(), guard);
    assert.equal(accepted.outcome, "committed");
    const conflicting = [
      [sc, { ...guard, patch: { title: "Other" } }],
      [{ ...sc, subject: "bob" }, guard],
      [sc, { ...guard, expectedVersion: 2 }],
    ] as const;
    for (const [principal, intent] of conflicting) {
      await assert.rejects(svc.apply(principal, "edit", [], NO_ABORT(), intent), /request conflict/);
    }
    assert.deepEqual((await svc.read(sc, { ids: ["node:edit"] }, NO_ABORT())).items, [replacement]);
    assert.deepEqual(await svc.apply(sc, "edit", [], NO_ABORT(), guard), accepted);
  }));

function evidenceFixture() {
  const ws = scope(crypto.randomUUID());
  const locator = {
    source: "fixture",
    path: "source.txt",
    commitSha: "a".repeat(40),
    lineStart: 1,
    lineEnd: 1,
    digest: new Bun.CryptoHasher("sha256").update("contents").digest("hex"),
  };
  const external: Scope = {
    ...ws,
    audit: {
      actor: { kind: "agent", id: "agent", name: "Agent" },
      via: "mcp",
      effectivePrincipal: { id: ws.subject, revision: ws.revision, scope: { permissions: ["graph.apply"] } },
    },
  };
  const source = {
    kind: "node",
    value: { id: "source", fillMode: "deterministic", content: "contents", evidence: locator },
  };
  const statement = { id: "statement", entityType: "statement", authorKind: "agent", acceptance: "proposed" };
  const grounding = {
    id: "ground",
    relationType: "grounded-in",
    fromId: "statement",
    toId: "source",
    active: true,
    evidence: locator,
  };

  const changes = [
    support("node:statement", { kind: "node", value: statement }),
    support("edge:ground", { kind: "edge", value: grounding }),
    support("node:parent", { kind: "node", value: { id: "parent", entityType: "parent", evidence: "statement" } }),
    support("node:child", { kind: "node", value: { id: "child", entityType: "child" } }),
  ] as const;
  return { ws, external, source, changes };
}

void test("evidence checks reject a late unsupported fact and roll back earlier graph writes", async () => {
  const { ws, external, source, changes } = evidenceFixture();
  const signal = NO_ABORT();
  await withGraph("madarch_evidence", 2, async (graph) => {
    assert.equal((await graph.apply(ws, "seed", [source], signal)).outcome, "committed");
    assert.equal((await graph.apply(external, "external", changes, signal)).outcome, "rolled_back");
    assert.deepEqual(
      (await graph.read(ws, { ids: ["node:statement", "edge:ground", "node:parent"] }, signal)).items,
      [],
    );
    const atomic = graph.atomic?.bind(graph);
    assert.ok(atomic);
    const result = await atomic(external, signal, async () => {
      assert.equal((await graph.apply(external, "statement", changes.slice(0, 2), signal)).outcome, "committed");
      assert.equal((await graph.apply(external, "parent", changes.slice(2, 3), signal)).outcome, "committed");
      const late = await graph.apply(external, "child", changes.slice(3), signal);
      if (late.outcome !== "committed") throw new Error("Rejected child");
    });
    assert.equal(result.outcome, "rolled_back");
    assert.deepEqual(
      (await graph.read(ws, { ids: ["node:statement", "edge:ground", "node:parent"] }, signal)).items,
      [],
    );
    assert.equal(
      (await graph.apply(external, "before-statement", [changes[2], ...changes.slice(0, 2)], signal)).outcome,
      "rolled_back",
    );
    assert.equal((await graph.apply(external, "after-statement", changes.slice(0, 3), signal)).outcome, "committed");
  });
});

void test("transactional node and edge queries see pending PostgreSQL writes", async () => {
  const ws = scope(crypto.randomUUID());
  const signal = NO_ABORT();
  await withGraph("madarch_atomic_queries", 1, async (graph) => {
    const atomic = graph.atomic?.bind(graph);
    assert.ok(atomic);
    const result = await atomic(ws, signal, async () => {
      const item = { id: "indexed", entityType: "example", name: "Needle" };
      const other = { ...item, id: "other", name: "Haystack" };
      const edge = { id: "edge", relationType: "example", fromId: item.id, toId: other.id, active: true };
      const write = await graph.apply(
        ws,
        "indexed",
        [
          { kind: "node", value: item },
          { kind: "node", value: other },
          { kind: "edge", value: edge },
        ],
        signal,
      );
      assert.equal(write.outcome, "committed");
      const nodes = await graph.read(
        ws,
        {
          nodeType: "example",
          nodeFields: [{ field: "name", value: " needle ", ignoreCase: true }],
        },
        signal,
      );
      assert.deepEqual(nodes.items, [{ kind: "node", value: item }]);
      const edges = await graph.read(ws, { edgeEndpointId: other.id }, signal);
      assert.deepEqual(edges.items, [{ kind: "edge", value: edge }]);
    });
    assert.equal(result.outcome, "committed");
  });
});

void test("an agent relationship cannot use a deterministic endpoint with a malformed locator", async () => {
  const { ws, external, source, changes } = evidenceFixture();
  const signal = NO_ABORT();
  const broken = {
    ...source,
    value: { ...source.value, id: "broken", evidence: { ...source.value.evidence, digest: "" } },
  };
  const edge = {
    kind: "edge",
    value: {
      id: "proof-edge",
      relationType: "example",
      fromId: "parent",
      toId: "broken",
      active: true,
      evidence: "statement",
    },
  };
  await withGraph("madarch_bad_locator", 1, async (graph) => {
    assert.equal((await graph.apply(ws, "seed", [source, broken], signal)).outcome, "committed");
    assert.equal((await graph.apply(external, "parent", changes.slice(0, 3), signal)).outcome, "committed");
    assert.equal((await graph.apply(external, "broken-edge", [edge], signal)).outcome, "rolled_back");
    const valid = { ...edge, value: { ...edge.value, toId: "source" } };
    assert.equal((await graph.apply(external, "valid-edge", [valid], signal)).outcome, "committed");
  });
});

void test("postgres idPrefix pagination filters visibility before SQL LIMIT on a long revoked range", async () => {
  const sc = scope(`prefix_revoked_${crypto.randomUUID()}`);
  const prefix = "revoked-tail:";
  const datePrefix = "revoked-date:";
  const textPrefix = "revoked-text:";
  const altTextPrefix = "revoked-text-alt:";
  await withStorage("madarch_id_prefix_revoked_seed", 1, async (store) => {
    const seeded = await store.transaction(NO_ABORT(), async (tx) => {
      await tx.query(
        `INSERT INTO madarch_graph_justifications (graph_id, id, fact, valid_from, revoked_at)
        SELECT $1, $2 || lpad(i::text, 6, '0'),
          jsonb_build_object('kind', 'node', 'value', jsonb_build_object('entityType', 'noise', 'id', i)),
          '2026-01-01T00:00:00Z',
          CASE WHEN i = 1 THEN NULL ELSE '2026-05-01T00:00:00Z' END
        FROM generate_series(1, 50000) AS i`,
        [sc.graphId, prefix],
      );
      await tx.query(
        `INSERT INTO madarch_graph_justifications (graph_id, id, fact, valid_from, revoked_at)
        SELECT $1, $2 || lpad(i::text, 6, '0'),
          jsonb_build_object('kind', 'node', 'value', jsonb_build_object('entityType', 'noise', 'id', i)),
          '2026-01-01',
          CASE WHEN i = 1 THEN NULL ELSE '2026-05-01' END
        FROM generate_series(1, 50000) AS i`,
        [sc.graphId, datePrefix],
      );
      await tx.query(
        `INSERT INTO madarch_graph_justifications (graph_id, id, fact, valid_from, revoked_at)
        SELECT $1, $2 || lpad(i::text, 6, '0'),
          jsonb_build_object('kind', 'node', 'value', jsonb_build_object('entityType', 'noise', 'id', i)),
          '2026-01-01T00:00:00Z',
          CASE WHEN i = 1 THEN NULL ELSE 'May 1, 2026' END
        FROM generate_series(1, 50000) AS i`,
        [sc.graphId, textPrefix],
      );
      await tx.query(
        `INSERT INTO madarch_graph_justifications (graph_id, id, fact, valid_from, revoked_at)
        SELECT $1, $2 || lpad(i::text, 6, '0'),
          jsonb_build_object('kind', 'node', 'value', jsonb_build_object('entityType', 'noise', 'id', i)),
          '2026-01-01T00:00:00Z',
          CASE WHEN i % 2 = 1 THEN NULL ELSE 'May 1, 2026' END
        FROM generate_series(1, 50000) AS i`,
        [sc.graphId, altTextPrefix],
      );
      await tx.query("ANALYZE madarch_graph_justifications");
    });
    assert.equal(seeded.outcome, "committed");
  });

  let queryCount = 0;
  let returnedRows = 0;
  const innerPg = createPostgres({ connectionString: PG_URL, max: 2, applicationName: "madarch_prefix_count" });
  const countingPg = {
    ...innerPg,
    async setup(ctx: Parameters<typeof innerPg.setup>[0]) {
      await innerPg.setup({
        ...ctx,
        provide(token, value, forConsumer) {
          if (token === storage) {
            const pgStorage = value as Storage;
            const wrapped: Storage = {
              ...pgStorage,
              transaction(sig, work) {
                return pgStorage.transaction(sig, (tx, handle) =>
                  work(
                    {
                      ...tx,
                      async query(sql, params) {
                        queryCount++;
                        const res = await tx.query(sql, params);
                        returnedRows += res.rows.length;
                        return res;
                      },
                    },
                    handle,
                  ),
                );
              },
            };
            return ctx.provide(token, wrapped as typeof value, forConsumer);
          }
          return ctx.provide(token, value, forConsumer);
        },
      });
    },
  };
  const kernel = createKernel({
    plugins: [countingPg, createPostgresGraphStorage(), createGraph()],
    grants: GRANTS,
  });
  await kernel.start();
  try {
    await kernel.use(graph, async (g) => {
      queryCount = 0;
      returnedRows = 0;
      const page = await g.read(
        sc,
        { idPrefix: prefix, limit: 1, asOf: "2026-06-01T00:00:00Z", includeJustifications: true },
        NO_ABORT(),
      );
      assert.deepEqual(
        page.items.map((item) => (item as { id: string }).id),
        [`${prefix}000001`],
      );
      assert.equal(page.cursor, undefined);
      assert.equal(queryCount, 1, `Expected 1 SQL query for filtered idPrefix page, got ${queryCount}`);
      assert.equal(returnedRows, 1, `Expected 1 row from storage for filtered idPrefix page, got ${returnedRows}`);

      queryCount = 0;
      returnedRows = 0;
      const datePage = await g.read(
        sc,
        { idPrefix: datePrefix, limit: 1, asOf: "2026-06-01T00:00:00Z", includeJustifications: true },
        NO_ABORT(),
      );
      assert.deepEqual(
        datePage.items.map((item) => (item as { id: string }).id),
        [`${datePrefix}000001`],
      );
      assert.equal(datePage.cursor, undefined);
      assert.equal(queryCount, 1, `Expected 1 SQL query for YYYY-MM-DD revoked idPrefix page, got ${queryCount}`);
      assert.equal(returnedRows, 1, `Expected 1 row from storage for YYYY-MM-DD revoked page, got ${returnedRows}`);

      queryCount = 0;
      returnedRows = 0;
      const beforeDateRevoke = await g.read(
        sc,
        { idPrefix: datePrefix, limit: 1, asOf: "2026-04-30T23:59:59Z", includeJustifications: true },
        NO_ABORT(),
      );
      assert.deepEqual(
        beforeDateRevoke.items.map((item) => (item as { id: string }).id),
        [`${datePrefix}000001`],
      );
      assert.ok(beforeDateRevoke.cursor, "Expected cursor before YYYY-MM-DD UTC midnight revocation");
      assert.equal(queryCount, 1, `Expected 1 SQL query before YYYY-MM-DD revocation, got ${queryCount}`);
      assert.equal(returnedRows, 2, `Expected 2 rows from storage before YYYY-MM-DD revocation, got ${returnedRows}`);

      queryCount = 0;
      returnedRows = 0;
      const textPage = await g.read(
        sc,
        { idPrefix: textPrefix, limit: 1, asOf: "2026-06-01T00:00:00Z", includeJustifications: true },
        NO_ABORT(),
      );
      assert.deepEqual(
        textPage.items.map((item) => (item as { id: string }).id),
        [`${textPrefix}000001`],
      );
      assert.equal(textPage.cursor, undefined);
      assert.equal(queryCount, 1, `Expected 1 SQL query for non-ISO dates on 50k rows, got ${queryCount}`);
      assert.equal(
        returnedRows,
        1,
        `Expected 1 row from storage for non-ISO revoked tail on 50k rows, got ${returnedRows}`,
      );

      queryCount = 0;
      returnedRows = 0;
      const altP1 = await g.read(
        sc,
        { idPrefix: altTextPrefix, limit: 1, asOf: "2026-06-01T00:00:00Z", includeJustifications: true },
        NO_ABORT(),
      );
      assert.deepEqual(
        altP1.items.map((item) => (item as { id: string }).id),
        [`${altTextPrefix}000001`],
      );
      assert.ok(altP1.cursor, "Expected cursor on page 1 of alternating non-ISO dates");
      assert.equal(queryCount, 1, `Expected 1 SQL query for alternating non-ISO page 1, got ${queryCount}`);
      assert.equal(returnedRows, 2, `Expected 2 rows from storage for alternating non-ISO page 1, got ${returnedRows}`);

      queryCount = 0;
      returnedRows = 0;
      const altP2 = await g.read(
        sc,
        {
          idPrefix: altTextPrefix,
          limit: 1,
          cursor: altP1.cursor,
          asOf: "2026-06-01T00:00:00Z",
          includeJustifications: true,
        },
        NO_ABORT(),
      );
      assert.deepEqual(
        altP2.items.map((item) => (item as { id: string }).id),
        [`${altTextPrefix}000003`],
      );
      assert.ok(altP2.cursor, "Expected cursor on page 2 of alternating non-ISO dates");
      assert.equal(queryCount, 1, `Expected 1 SQL query for alternating non-ISO page 2, got ${queryCount}`);
      assert.equal(returnedRows, 2, `Expected 2 rows from storage for alternating non-ISO page 2, got ${returnedRows}`);

      queryCount = 0;
      returnedRows = 0;
      const rightAfterTextRevoke = await g.read(
        sc,
        { idPrefix: textPrefix, limit: 1, asOf: "2026-05-02T01:00:00Z", includeJustifications: true },
        NO_ABORT(),
      );
      assert.deepEqual(
        rightAfterTextRevoke.items.map((item) => (item as { id: string }).id),
        [`${textPrefix}000001`],
      );
      assert.equal(rightAfterTextRevoke.cursor, undefined);
      assert.equal(queryCount, 1, `Expected 1 SQL query right after non-ISO revocation, got ${queryCount}`);
      assert.equal(returnedRows, 1, `Expected 1 row from storage right after non-ISO revocation, got ${returnedRows}`);

      queryCount = 0;
      returnedRows = 0;
      const beforeTextRevoke = await g.read(
        sc,
        { idPrefix: textPrefix, limit: 1, asOf: "2026-04-30T23:59:59Z", includeJustifications: true },
        NO_ABORT(),
      );
      assert.deepEqual(
        beforeTextRevoke.items.map((item) => (item as { id: string }).id),
        [`${textPrefix}000001`],
      );
      assert.ok(beforeTextRevoke.cursor, "Expected cursor before non-ISO revocation");
      assert.equal(queryCount, 1, `Expected 1 SQL query before non-ISO revocation, got ${queryCount}`);
      assert.equal(returnedRows, 2, `Expected 2 rows from storage before non-ISO revocation, got ${returnedRows}`);
    });
  } finally {
    await kernel.stop();
  }
});

void test("postgres idPrefix matches read-by-ids on ambiguous local midnight under TZ=America/Havana and TZ=Antarctica/Casey", async () => {
  const cases = [
    {
      tz: "America/Havana",
      date: "Nov 1, 2026",
      times: ["2026-11-01T03:30:00Z", "2026-11-01T04:30:00Z", "2026-11-01T05:30:00Z"],
      mid: "2026-11-01T04:30:00Z",
    },
    {
      tz: "Antarctica/Casey",
      date: "Mar 5, 2010",
      times: ["2010-03-04T12:30:00Z", "2010-03-04T13:30:00Z", "2010-03-04T15:30:00Z", "2010-03-04T16:30:00Z"],
      mid: "2010-03-04T13:30:00Z",
    },
  ];
  for (const tc of cases) {
    const script = `
      import assert from "node:assert/strict";
      import { createKernel } from "./packages/kernel/src/bootstrap.ts";
      import { graph, graphStorage, GRAPH_EVENTS } from "./packages/contracts/graph/src/index.ts";
      import { storage } from "./packages/contracts/storage/src/index.ts";
      import { createGraph } from "./plugins/data/graph/src/index.ts";
      import { createPostgres } from "./plugins/storage/postgres/src/index.ts";
      import { createPostgresGraphStorage } from "./plugins/storage/graph/src/index.ts";
      const url = process.env.MADARCH_TEST_PG_URL;
      const dateStr = ${JSON.stringify(tc.date)};
      const times = ${JSON.stringify(tc.times)};
      const midAt = ${JSON.stringify(tc.mid)};
      const abort = () => new AbortController().signal;
      const sc = { graphId: "dst_" + crypto.randomUUID(), subject: "alice", revision: "1" };
      const prefix = "dst-fact:";
      const validId = prefix + "valid";
      const revokedId = prefix + "revoked";
      const kernel = createKernel({
        plugins: [
          createPostgres({ connectionString: url, max: 2, applicationName: "madarch_dst_midnight" }),
          createPostgresGraphStorage(),
          createGraph(),
        ],
        grants: {
          postgres: { read: [], provide: [storage] },
          "graph-storage-postgres": { read: [storage], provide: [graphStorage] },
          "system.graph": { read: [graphStorage], provide: [{ ...graph, extensions: GRAPH_EVENTS }] },
        },
      });
      await kernel.start();
      try {
        await kernel.use(graph, async (g) => {
          await g.apply(sc, "seed", [
            { kind: "support", value: { id: validId, fact: { kind: "node", value: { id: "v", entityType: "t" } }, validFrom: dateStr } },
            { kind: "support", value: { id: revokedId, fact: { kind: "node", value: { id: "r", entityType: "t" } }, validFrom: "Jan 1, 2000" } },
            { kind: "revoke", value: { id: revokedId, revokedAt: dateStr } },
          ], abort());
          for (const asOf of times) {
            const byIds = await g.read(sc, { ids: [validId, revokedId], asOf, includeJustifications: true }, abort());
            const byPrefix = await g.read(sc, { idPrefix: prefix, limit: 10, asOf, includeJustifications: true }, abort());
            const idsOut = byIds.items.map((item) => item.id).sort();
            const prefixOut = byPrefix.items.map((item) => item.id).sort();
            assert.deepEqual(prefixOut, idsOut, "idPrefix and ids diverged at " + asOf);
          }
          const mid = await g.read(sc, { idPrefix: prefix, limit: 10, asOf: midAt, includeJustifications: true }, abort());
          assert.deepEqual(mid.items.map((item) => item.id), [validId]);
        });
      } finally {
        await kernel.stop();
      }
    `;
    const proc = Bun.spawn([process.execPath, "-e", script], {
      cwd: process.cwd(),
      env: { ...process.env, TZ: tc.tz, MADARCH_TEST_PG_URL: PG_URL },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [exitCode, stdout, stderr] = await Promise.all([
      proc.exited,
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    assert.equal(exitCode, 0, `TZ=${tc.tz} child failed:\nstdout: ${stdout}\nstderr: ${stderr}`);
  }
});

void test("postgres idPrefix lookup uses the C-collated B-tree range index under a generic plan", async () => {
  const sc = scope(`prefix_${crypto.randomUUID()}`);
  const missingPrefix = "fill-handoff:missing:producer:";
  const missingUpper = "fill-handoff:missing:producer;";
  const targetPrefix = "fill-handoff:run-1:producer:";
  await withGraph("madarch_id_prefix", 2, async (g) => {
    await withStorage("madarch_id_prefix_seed", 1, async (store) => {
      const seeded = await store.transaction(NO_ABORT(), async (tx) => {
        await tx.query(
          `INSERT INTO madarch_graph_justifications (graph_id, id, fact, valid_from)
          SELECT $1, 'node:' || lpad(i::text, 6, '0'),
            jsonb_build_object('kind', 'node', 'value', jsonb_build_object('entityType', 'noise', 'id', i)),
            '2026-01-01T00:00:00Z' FROM generate_series(1, 50000) AS i`,
          [sc.graphId],
        );
        await tx.query("ANALYZE madarch_graph_justifications");
      });
      assert.equal(seeded.outcome, "committed");
    });

    await g.apply(
      sc,
      "handoffs",
      [
        support(`${targetPrefix}s1`, { kind: "handoff", n: 1 }),
        support(`${targetPrefix}s2`, { kind: "handoff", n: 2 }),
        support("fill-handoff:run-1:other:s1", { kind: "handoff", n: 99 }),
      ],
      NO_ABORT(),
    );

    const hit = await g.read(sc, { idPrefix: targetPrefix, includeJustifications: true }, NO_ABORT());
    assert.deepEqual(
      hit.items.map((item) => (item as { id: string }).id),
      [`${targetPrefix}s1`, `${targetPrefix}s2`],
    );
    const miss = await g.read(sc, { idPrefix: missingPrefix, includeJustifications: true }, NO_ABORT());
    assert.equal(miss.items.length, 0);

    await withStorage("madarch_id_prefix_explain", 1, async (store) => {
      const res = await store.transaction(NO_ABORT(), async (tx) => {
        await tx.query("SET LOCAL plan_cache_mode = force_generic_plan");
        await tx.query(
          `PREPARE p_id_prefix (text, text, text, int) AS
          SELECT id, fact, valid_from, revoked_at FROM madarch_graph_justifications
          WHERE graph_id = $1 AND id COLLATE "C" >= $2 AND id COLLATE "C" < $3
          ORDER BY id COLLATE "C" LIMIT $4`,
        );
        const { rows } = await tx.query(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT) EXECUTE p_id_prefix('${sc.graphId}', '${missingPrefix}', '${missingUpper}', 2)`,
        );
        await tx.query("DEALLOCATE p_id_prefix");
        return rows.map((row) => String(row["QUERY PLAN"])).join("\n");
      });
      assert.equal(res.outcome, "committed");
      const plan = res.value;
      console.info(plan);
      assert.ok(
        plan.includes("madarch_graph_id_prefix_c"),
        `Expected index scan on madarch_graph_id_prefix_c:\n${plan}`,
      );
      assert.ok(!plan.includes("Seq Scan"), `Unexpected Seq Scan:\n${plan}`);
      assert.ok(!plan.includes("Rows Removed by Filter"), `Unexpected full-graph filter:\n${plan}`);
      assert.ok(plan.includes("rows=0 loops=1"), `Expected 0 rows for missing prefix:\n${plan}`);
    });

    // Wide existing prefix ("node:" with 50,000 matching rows): keyset pagination + asOf + generic plans.
    const wideP1 = await g.read(sc, { idPrefix: "node:", limit: 1, includeJustifications: true }, NO_ABORT());
    assert.deepEqual(
      wideP1.items.map((item) => (item as { id: string }).id),
      ["node:000001"],
    );
    assert.ok(wideP1.cursor, "Expected cursor after page 1 on wide prefix");
    const wideP2 = await g.read(
      sc,
      { idPrefix: "node:", limit: 1, cursor: wideP1.cursor, includeJustifications: true },
      NO_ABORT(),
    );
    assert.deepEqual(
      wideP2.items.map((item) => (item as { id: string }).id),
      ["node:000002"],
    );
    assert.ok(wideP2.cursor, "Expected cursor after page 2 on wide prefix");

    await g.apply(
      sc,
      "revoke-first-two",
      [
        { kind: "revoke", value: { id: "node:000001", revokedAt: "2026-06-01T00:00:00Z" } },
        { kind: "revoke", value: { id: "node:000002", revokedAt: "2026-06-01T00:00:00Z" } },
      ],
      NO_ABORT(),
    );
    const asOfAfterP1 = await g.read(
      sc,
      { idPrefix: "node:", limit: 1, asOf: "2026-06-01T00:00:00Z", includeJustifications: true },
      NO_ABORT(),
    );
    assert.deepEqual(
      asOfAfterP1.items.map((item) => (item as { id: string }).id),
      ["node:000003"],
    );
    assert.ok(asOfAfterP1.cursor);
    const asOfAfterP2 = await g.read(
      sc,
      {
        idPrefix: "node:",
        limit: 1,
        cursor: asOfAfterP1.cursor,
        asOf: "2026-06-01T00:00:00Z",
        includeJustifications: true,
      },
      NO_ABORT(),
    );
    assert.deepEqual(
      asOfAfterP2.items.map((item) => (item as { id: string }).id),
      ["node:000004"],
    );
    const asOfBeforeP1 = await g.read(
      sc,
      { idPrefix: "node:", limit: 1, asOf: "2026-02-01T00:00:00Z", includeJustifications: true },
      NO_ABORT(),
    );
    assert.deepEqual(
      asOfBeforeP1.items.map((item) => (item as { id: string }).id),
      ["node:000001"],
    );

    await withStorage("madarch_id_prefix_wide_explain", 1, async (store) => {
      const res = await store.transaction(NO_ABORT(), async (tx) => {
        await tx.query("SET LOCAL plan_cache_mode = force_generic_plan");
        await tx.query(
          `PREPARE p_wide_first (text, text, text, int) AS
          SELECT id, fact, valid_from, revoked_at FROM madarch_graph_justifications
          WHERE graph_id = $1 AND id COLLATE "C" >= $2 AND id COLLATE "C" < $3
          ORDER BY id COLLATE "C" LIMIT $4`,
        );
        const firstRows = (
          await tx.query(
            `EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT) EXECUTE p_wide_first('${sc.graphId}', 'node:', 'node;', 2)`,
          )
        ).rows
          .map((row) => String(row["QUERY PLAN"]))
          .join("\n");
        await tx.query("DEALLOCATE p_wide_first");

        await tx.query(
          `PREPARE p_wide_next (text, text, text, text, int) AS
          SELECT id, fact, valid_from, revoked_at FROM madarch_graph_justifications
          WHERE graph_id = $1 AND id COLLATE "C" >= $2 AND id COLLATE "C" > $3 AND id COLLATE "C" < $4
          ORDER BY id COLLATE "C" LIMIT $5`,
        );
        const nextRows = (
          await tx.query(
            `EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT) EXECUTE p_wide_next('${sc.graphId}', 'node:', 'node:000001', 'node;', 2)`,
          )
        ).rows
          .map((row) => String(row["QUERY PLAN"]))
          .join("\n");
        await tx.query("DEALLOCATE p_wide_next");
        return { firstRows, nextRows };
      });
      assert.equal(res.outcome, "committed");
      for (const [label, plan] of [
        ["wide_first", res.value.firstRows],
        ["wide_next", res.value.nextRows],
      ] as const) {
        console.info(`[${label}]\n${plan}`);
        assert.ok(plan.includes("Limit"), `Expected Limit in ${label}:\n${plan}`);
        assert.ok(plan.includes("madarch_graph_id_prefix_c"), `Expected index scan in ${label}:\n${plan}`);
        assert.ok(!plan.includes("Seq Scan"), `Unexpected Seq Scan in ${label}:\n${plan}`);
        assert.ok(!plan.includes("Rows Removed by Filter"), `Unexpected filter scan in ${label}:\n${plan}`);
        assert.ok(plan.includes("rows=2 loops=1"), `Expected bounded 2 rows in ${label}:\n${plan}`);
      }
    });
  });
});

async function seedObservedGraph(graphId: string, signal: AbortSignal) {
  await withStorage("graph_observe_seed", 1, async (store) => {
    const result = await store.transaction(signal, async (tx) => {
      await tx.query(
        `INSERT INTO madarch_graph_justifications (graph_id,id,fact,valid_from)
          SELECT $1, 'node:' || id, jsonb_build_object('kind','node','value',jsonb_build_object(
            'id',id,'entityType',CASE WHEN i = 13000 THEN 'private' ELSE 'item' END,
            'fields',jsonb_build_object('path','./src/example.ts','body','Needle ' || i,'flag',true),
            'evidence',jsonb_build_object('verifiedAt','2026-01-01T00:00:00Z','commitSha','test'))),
            '2026-01-01T00:00:00Z'
          FROM generate_series(1,13000) AS i CROSS JOIN LATERAL (SELECT lpad(i::text,5,'0') AS id) ids`,
        [graphId],
      );
    });
    assert.equal(result.outcome, "committed");
  });
}

void test("Postgres observes 13,000 nodes without returning their bodies and pages scoped search", async () => {
  const sc = scope(`observed_${crypto.randomUUID()}`);
  const signal = NO_ABORT();
  await withGraph("graph_observe", 2, async (g) => {
    await seedObservedGraph(sc.graphId, signal);
    const start = performance.now();
    const observation = await g.observe?.(sc, ["item"], signal);
    const elapsed = performance.now() - start;
    assert.deepEqual(observation?.types, [
      { type: "item", count: 12999, fields: ["entityType", "evidence", "fields", "id"], kinds: [] },
    ]);
    assert.deepEqual(observation.freshness, { verifiedAt: "2026-01-01T00:00:00Z", commitSha: "test" });
    assert.ok(elapsed < 1000, `observe: ${elapsed.toFixed(2)} ms`);
    console.info(`Graph observation: ${elapsed.toFixed(2)} ms`);
    const filter = { allowed: ["item"], type: "item", path: "src", fields: { flag: true }, query: "needle", limit: 2 };
    const first = await g.search?.(sc, filter, signal);
    assert.equal(first?.total, 12999);
    assert.deepEqual(
      first.items.map(({ id }) => id),
      ["node:00001", "node:00002"],
    );
    const next = await g.search?.(sc, { ...filter, after: "00002" }, signal);
    assert.ok(next);
    assert.deepEqual(
      next.items.map(({ id }) => id),
      ["node:00003", "node:00004"],
    );
  });
});
