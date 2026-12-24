import assert from "node:assert/strict";
import { test } from "node:test";
import { createKernel } from "../../packages/kernel/src/bootstrap.ts";
import { graph, graphStorage, GRAPH_EVENTS } from "../../packages/contracts/graph/src/index.ts";
import { storage } from "../../packages/contracts/storage/src/index.ts";
import { createGraph } from "../../plugins/data/graph/src/index.ts";
import { createPostgres } from "../../plugins/storage/postgres/src/index.ts";
import { createPostgresGraphStorage } from "../../plugins/storage/graph/src/index.ts";
import { gate, NO_ABORT, PG_URL } from "./pg-helpers.ts";

function boot() {
  return createKernel({
    plugins: [createPostgres({ connectionString: PG_URL }), createPostgresGraphStorage(), createGraph()],
    grants: {
      postgres: { read: [], provide: [storage] },
      "graph-storage-postgres": { read: [storage], provide: [graphStorage] },
      "system.graph": { read: [graphStorage], provide: [{ ...graph, extensions: GRAPH_EVENTS }] },
    },
  });
}

async function verifyIndexedReads(
  reader: ReturnType<typeof boot>,
  writer: ReturnType<typeof boot>,
  scope: { graphId: string; subject: string; revision: string },
  signal: AbortSignal,
): Promise<void> {
  const edgeFact = { kind: "edge", value: { id: "e1", fromId: "n1", toId: "n2", relationType: "links", active: true } };
  const longKey = "k".repeat(270);
  const tagged = { kind: "node", value: { id: "n2", entityType: "item", tag: " Alpha ", code: longKey } };
  await writer.use(graphStorage, (st) =>
    st.transaction(scope, signal, (tx) =>
      tx.upsert([
        { id: "node:raw", fact: { kind: "node", value: "non-object" }, validFrom: "1970-01-01T00:00:00.000Z" },
      ]),
    ),
  );
  await writer.use(graph, (g) => g.apply(scope, "idx-seed", [edgeFact, tagged], signal));
  const edges = await reader.use(graph, (g) => g.read(scope, { edgeEndpointId: "n1" }, signal));
  assert.deepEqual(edges.items, [edgeFact]);
  const matched = await reader.use(graph, (g) =>
    g.read(scope, { nodeType: "item", nodeFields: [{ field: "tag", value: "alpha", ignoreCase: true }] }, signal),
  );
  assert.deepEqual(matched.items, [tagged]);
  const fallback = await reader.use(graph, (g) =>
    g.read(scope, { nodeType: "item", nodeFields: [{ field: "code", value: longKey }] }, signal),
  );
  assert.deepEqual(fallback.items, [tagged]);
  const miss = await reader.use(graph, (g) =>
    g.read(scope, { nodeType: "item", nodeFields: [{ field: "tag", value: "alpha", ignoreCase: false }] }, signal),
  );
  assert.deepEqual(miss.items, []);
}

void test("cached PostgreSQL graph snapshots follow committed changes from another kernel", async () => {
  const [reader, writer] = [boot(), boot()];
  const scope = { graphId: crypto.randomUUID(), subject: "reader", revision: "1" };
  const signal = NO_ABORT();
  const fact = { kind: "node", value: { id: "n1", entityType: "example", details: { name: "First" } } };
  try {
    await Promise.all([reader.start(), writer.start()]);
    const read = () => reader.use(graph, (g) => g.read(scope, {}, signal));
    const readType = (nodeType: string) => reader.use(graph, (g) => g.read(scope, { nodeType }, signal));
    assert.deepEqual((await read()).items, []);
    const staged = gate();
    const commit = gate();
    const write = writer.use(graphStorage, (st) =>
      st.transaction(scope, signal, async (tx) => {
        await tx.upsert([{ id: "node:n1", fact, validFrom: "1970-01-01T00:00:00.000Z" }]);
        staged.resolve();
        await commit.promise;
      }),
    );
    try {
      await Promise.race([staged.promise, write]);
      assert.deepEqual((await read()).items, []);
      assert.deepEqual((await readType("example")).items, []);
    } finally {
      commit.resolve();
      assert.equal((await write).outcome, "committed");
    }
    const page = await read();
    assert.deepEqual(page.items, [fact]);
    (page.items[0] as typeof fact).value.details.name = "Client mutation";
    assert.deepEqual((await read()).items, [fact]);
    assert.deepEqual((await readType("example")).items, [fact]);
    assert.deepEqual((await readType("other")).items, []);
    await verifyIndexedReads(reader, writer, scope, signal);
  } finally {
    await Promise.all([reader.stop(), writer.stop()]);
  }
});

function countRows<T>(
  row: (id: string, validFrom: string, revokedAt?: string, entityId?: string, type?: string) => T,
  iso: (offset: number) => string,
) {
  return [
    row("live", iso(0)),
    row("alias", iso(-60000), undefined, "live"),
    row("revoked", iso(-60000), iso(0)),
    row("future", iso(60000)),
    row("future-revoked", iso(-60000).replace("Z", "+00:00"), iso(60000)),
    row("other-type", iso(-60000), undefined, "other-type", "private"),
  ];
}
void test("PostgreSQL counts respect graph, exact visibility boundaries, and node identity", async () => {
  const k = boot();
  const scope = { graphId: crypto.randomUUID(), subject: "reader", revision: "1" };
  const signal = NO_ABORT();
  const now = Date.now();
  const iso = (offset: number) => new Date(now + offset).toISOString();
  const row = (id: string, validFrom: string, revokedAt?: string, entityId = id, type = "item") => ({
    id: `node:${id}`,
    validFrom,
    ...(revokedAt ? { revokedAt } : {}),
    fact: { kind: "node", value: { id: entityId, entityType: type } },
  });
  await k.start();
  try {
    await k.use(graphStorage, async (st) => {
      const write = (sc: typeof scope, rows: ReturnType<typeof row>[]) =>
        st.transaction(sc, signal, (tx) => tx.upsert(rows));
      const empty = await st.countNodesWithRevision?.(scope, ["item"], now, signal);
      assert.deepEqual(empty, { revision: "0", counts: new Map() });
      assert.equal((await write(scope, countRows(row, iso))).outcome, "committed");
      assert.equal(
        (await write({ ...scope, graphId: crypto.randomUUID() }, [row("other-graph", iso(-1))])).outcome,
        "committed",
      );
      assert.deepEqual(await st.countNodes?.(scope, ["item", "empty"], now, signal), new Map([["item", 2]]));
      const snapshot = await st.countNodesWithRevision?.(scope, ["item", "empty"], now, signal);
      assert.ok(snapshot && snapshot.revision !== "0");
      assert.deepEqual(snapshot.counts, new Map([["item", 2]]));
      assert.equal(
        (await write(scope, [row("legacy-date", new Date(now - 60_000).toUTCString())])).outcome,
        "committed",
      );
      assert.equal(await st.countNodes?.(scope, ["item"], now, signal), undefined);
    });
    const page = await k.use(graph, (g) => g.read(scope, { nodeType: "item", asOf: iso(0) }, signal));
    assert.equal(page.items.length, 4);
  } finally {
    await k.stop();
  }
});
