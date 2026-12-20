import assert from "node:assert/strict";
import { test } from "node:test";
import { createKernel } from "../../packages/kernel/src/bootstrap.ts";
import { graph, graphStorage } from "../../packages/contracts/graph/src/index.ts";
import { storage } from "../../packages/contracts/storage/src/index.ts";
import { createGraph } from "../../plugins/data/graph/src/index.ts";
import { createPostgres } from "../../plugins/storage/postgres/src/index.ts";
import { createPostgresGraphStorage } from "../../plugins/storage/graph/src/index.ts";
import { gate, NO_ABORT, PG_URL } from "./pg-helpers.ts";

function boot() {
  return createKernel({
    plugins: [createPostgres({ connectionString: PG_URL }), createPostgresGraphStorage(), createGraph()],
    grants: {
      postgres: { read: [], provide: [storage.name] },
      "graph-storage-postgres": { read: [storage.name], provide: [graphStorage.name] },
      "system.graph": { read: [graphStorage.name], provide: [graph.name] },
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
