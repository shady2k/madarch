import assert from "node:assert/strict";
import { test } from "node:test";
import { graph, graphStorage, type Graph, type GraphStorage } from "../../packages/contracts/graph/src/index.ts";
import { createKernel } from "../../packages/kernel/src/bootstrap.ts";
import { createGraph } from "../../plugins/data/graph/src/index.ts";
import { createMemoryGraphStorage } from "../../plugins/storage/graph-memory/src/index.ts";
import { createPostgres } from "../../plugins/storage/postgres/src/index.ts";
import { createPostgresGraphStorage } from "../../plugins/storage/graph/src/index.ts";
import { gate, NO_ABORT, PG_URL } from "./pg-helpers.ts";

const node = (version: number) => [{ kind: "node", value: { id: "target", entityType: "task", version } }];
const edge = [{ kind: "edge", value: { id: "edge", fromId: "another", toId: "target", active: true } }];
const committed = { outcome: "committed" };
const rolledBack = { outcome: "rolled_back" };
function orderedWrites() {
  const locked = gate(),
    contender = gate(),
    release = gate();
  let armed = false,
    calls = 0;
  const plugin = createPostgresGraphStorage();
  let original: GraphStorage["transaction"];
  function capture(ctx: Parameters<typeof plugin.setup>[0]) {
    return plugin.setup({
      ...ctx,
      provide(token, value) {
        const backend = value as GraphStorage;
        original = backend.transaction.bind(backend);
        return ctx.provide(token, { ...value, transaction });
      },
    });
  }
  const transaction: GraphStorage["transaction"] = (scope, signal, work) => {
    if (!armed) return original(scope, signal, work);
    calls += 1;
    if (calls === 1)
      return original(scope, signal, async (tx) => {
        locked.resolve();
        await release.promise;
        await work(tx);
      });
    const pending = original(scope, signal, work);
    contender.resolve();
    armed = false;
    return pending;
  };
  return {
    storage: { ...plugin, setup: capture },
    run: raceWithLock(locked, contender, release, () => {
      armed = true;
    }),
  };
}

function raceWithLock(
  locked: ReturnType<typeof gate>,
  contender: ReturnType<typeof gate>,
  release: ReturnType<typeof gate>,
  arm: () => void,
) {
  return async function run<T>(first: () => Promise<T>, second: () => Promise<T>) {
    arm();
    const a = first();
    try {
      await Promise.race([
        locked.promise,
        a.then(() => {
          throw new Error("First write did not acquire lock");
        }),
      ]);
      const b = second();
      await Promise.race([
        contender.promise,
        b.then(() => {
          throw new Error("Second write did not enter storage");
        }),
      ]);
      release.resolve();
      return await Promise.all([a, b]);
    } finally {
      release.resolve();
    }
  };
}

async function withGraph(run: (graph: Graph, race: ReturnType<typeof orderedWrites>["run"]) => Promise<void>) {
  const ordered = orderedWrites();
  const plugins = [createPostgres({ connectionString: PG_URL, max: 4 }), ordered.storage, createGraph()];
  const grants = Object.fromEntries(
    plugins.map(({ manifest: m }) => [m.id, { read: m.requires, provide: m.provides }]),
  );
  const kernel = createKernel({ plugins, grants });
  await kernel.start();
  try {
    await kernel.use(graph, (backend) => run(backend, ordered.run));
  } finally {
    await kernel.stop();
  }
}

async function assertHistory(backend: Graph, scope: Parameters<Graph["apply"]>[0], sig: AbortSignal) {
  const events = await backend.listEvents?.(scope, { topic: "entity.deleted" }, sig);
  assert.equal(events?.items.length, 1);
  const event = events.items[0];
  assert.ok(event);
  assert.equal(event.actor, "fixture");
  assert.equal(event.entityId, "target");
  const { revokedAt, version } = event.payload as { revokedAt: string; version: number };
  assert.equal(version, 1);
  const earlier = new Date(Date.parse(revokedAt) - 1).toISOString();
  assert.deepEqual((await backend.read(scope, { asOf: revokedAt }, sig)).items, []);
  assert.equal((await backend.read(scope, { asOf: earlier }, sig)).items.length, 1);
}
const revokedGap = (entityId: string, fix: string) => ({
  ...rolledBack,
  reason: "revoked_node",
  gaps: [{ code: "revoked_node", entityId, fix }],
});
const revokedNode = revokedGap(
  "node:target",
  "Node node:target was deleted/revoked and cannot be recreated with the same ID. Use a new ID.",
);
const revokedEndpoint = revokedGap(
  "edge:edge",
  "Endpoint node:target is deleted/revoked and cannot be linked. Use a live node ID.",
);
function rejection(other: "edge" | "update", deleteFirst: boolean) {
  if (other === "update") return { ...rolledBack, conflict: "version" };
  return deleteFirst ? revokedEndpoint : { ...rolledBack, conflict: "relations" };
}
for (const other of ["edge", "update"] as const) {
  for (const deleteFirst of [true, false]) {
    void test(`PostgreSQL serializes delete and ${other} (delete first: ${String(deleteFirst)})`, () =>
      withGraph(async (backend, race) => {
        const scope = { graphId: crypto.randomUUID(), subject: "fixture", revision: "1" };
        const sig = NO_ABORT();
        assert.deepEqual(await backend.apply(scope, "seed", node(1), sig), committed);
        const del = (req = "delete", expectedVersion = 1) =>
          backend.apply(scope, req, [], sig, { id: "target", entityType: "task", expectedVersion });
        const write = () =>
          other === "edge"
            ? backend.apply(scope, "link", edge, sig)
            : backend.apply(scope, "update", node(2), sig, {
                id: "target",
                expectedVersion: 1,
                observedVersion: 1,
                patch: {},
              });
        const [winner, loser] = await (deleteFirst ? race(del, write) : race(write, del));
        assert.equal(winner.outcome, "committed");
        assert.deepEqual(loser, rejection(other, deleteFirst));
        const events = await backend.listEvents?.(scope, { topic: "entity.deleted" }, sig);
        assert.equal(events?.items.length, deleteFirst ? 1 : 0);
        if (!deleteFirst) return;
        assert.deepEqual(await del(), committed);
        assert.deepEqual(await del("delete", 2), rolledBack);
        assert.deepEqual(await backend.apply(scope, "recreate", node(1), sig), revokedNode);
        await assertHistory(backend, scope, sig);
      }));
  }
}

void test("PostgreSQL scopes delete to its graph and blocks an incident key relation", () =>
  withGraph(async (backend) => {
    const scope = { graphId: crypto.randomUUID(), subject: "fixture", revision: "1" };
    const foreign = { ...scope, graphId: crypto.randomUUID() };
    const sig = NO_ABORT();
    const guard = { id: "target", entityType: "task", expectedVersion: 1 };
    assert.deepEqual(await backend.apply(scope, "seed", node(1), sig), committed);
    assert.deepEqual(await backend.apply(foreign, "delete", [], sig, guard), { ...rolledBack, conflict: "version" });
    const key = {
      kind: "edge",
      value: { id: "key", relationType: "partOf", fromId: "target", toId: "owner", active: true },
    };
    assert.deepEqual(await backend.apply(scope, "key", [key], sig), committed);
    assert.deepEqual(await backend.apply(scope, "delete", [], sig, guard), { ...rolledBack, conflict: "relations" });
    assert.equal((await backend.read(scope, { ids: ["node:target"] }, sig)).items.length, 1);
    await backend
      .apply(scope, "delete-owned", [], sig, { ...guard, ownedEdge: { relationType: "partOf", side: "from" } })
      .then((result) => {
        assert.deepEqual(result, committed);
      });
    assert.deepEqual((await backend.read(scope, { ids: ["node:target", "edge:key"] }, sig)).items, []);
  }));

void test("incident edge visibility agrees at both sub-millisecond boundaries", async () => {
  const at = "2026-01-01T00:00:00.000Z";
  const fraction = "2026-01-01T00:00:00.000500Z";
  const plugins = [
    [createMemoryGraphStorage()],
    [createPostgres({ connectionString: PG_URL }), createPostgresGraphStorage()],
  ];
  for (const adapters of plugins) {
    const fixture = [...adapters, createGraph()];
    const grants = Object.fromEntries(
      fixture.map(({ manifest: m }) => [m.id, { read: m.requires, provide: m.provides }]),
    );
    const kernel = createKernel({ plugins: fixture, grants });
    await kernel.start();
    try {
      await assertEdgeBoundary(kernel, at, fraction, false);
      await assertEdgeBoundary(kernel, at, fraction, true);
    } finally {
      await kernel.stop();
    }
  }
});

async function assertEdgeBoundary(
  kernel: ReturnType<typeof createKernel>,
  at: string,
  fraction: string,
  revoked: boolean,
) {
  const scope = { graphId: crypto.randomUUID(), subject: "fixture", revision: "1" };
  const sig = NO_ABORT();
  const id = "edge:fraction";
  const fact = { kind: "edge", value: { id: "fraction", fromId: "from", toId: "to", active: true } };
  const validFrom = revoked ? "2025-01-01T00:00:00Z" : fraction;
  await kernel.use(graph, async (svc) => {
    assert.deepEqual(
      await svc.apply(scope, "link", [{ kind: "support", value: { id, fact, validFrom } }], sig),
      committed,
    );
    if (revoked)
      assert.deepEqual(
        await svc.apply(scope, "unlink", [{ kind: "revoke", value: { id, revokedAt: fraction } }], sig),
        committed,
      );
    const { items } = await svc.read(scope, { asOf: at, edgeEndpointId: "to" }, sig);
    assert.equal(items.length, revoked ? 0 : 1);
  });
  const matches: (boolean | undefined)[] = [];
  await kernel.use(graphStorage, async (svc) => {
    const result = await svc.transaction(scope, sig, async (tx) => {
      for (const endpoint of ["from", "to"]) matches.push(await tx.hasLiveEdges?.(endpoint, at));
    });
    assert.deepEqual(result, committed);
  });
  assert.deepEqual(matches, [!revoked, !revoked]);
}
