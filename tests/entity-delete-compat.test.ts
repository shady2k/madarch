import assert from "node:assert/strict";
import { test } from "node:test";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { graph, graphStorage } from "../packages/contracts/graph/src/index.ts";
import { deleteEntity } from "../packages/entity-runtime/src/delete.ts";
import { entityExtensions } from "../packages/entity-runtime/src/index.ts";
import type { EntityOperationSpec } from "../packages/entity-runtime/src/operations.ts";
import type { OperationProvider } from "../packages/contracts/operations/src/index.ts";
import { buildEntityWiring } from "../apps/madarch/src/entities.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { write } from "../plugins/data/graph/src/write.ts";
import { createMemoryGraphStorage } from "../plugins/storage/graph-memory/src/index.ts";

const scope = { graphId: "g", subject: "s", revision: "1" };
const signal = new AbortController().signal;
const unexpected = (): never => {
  throw new Error("Replay must not access graph rows or write receipts");
};

void test("pre-delete receipts replay without reading or rewriting the graph", async () => {
  const patch = { name: "after" };
  const entity = { entityType: "use-case", id: "uc", name: "after", version: 2 };
  const guarded = { intent: '["s","uc",1,{"name":"after"}]', value: { entity } };
  const unguarded =
    '[{"action":"upsert","fact":{"kind":"node","value":{"a":[null,null],"id":"uc"}},"id":"node:uc","validFrom":"1970-01-01T00:00:00.000Z"}]';
  const receipts = new Map([
    ["legacy-create", unguarded],
    ["legacy-update", JSON.stringify(guarded)],
  ]);
  const service = write({
    read: unexpected,
    async transaction(_scope, _signal, work) {
      await work({
        receipt: (id) => Promise.resolve(receipts.get(id)),
        getByIds: unexpected,
        upsert: unexpected,
        record: unexpected,
      });
      return { outcome: "committed" };
    },
  });
  const create = [{ kind: "node", value: { id: "uc", unused: undefined, a: [undefined, null] } }];
  assert.deepEqual(await service(scope, "legacy-create", create, signal), { outcome: "committed" });
  const guard = { id: "uc", expectedVersion: 1, observedVersion: 2, patch };
  assert.deepEqual(await service(scope, "legacy-update", [], signal, guard), {
    outcome: "committed",
    value: { entity },
  });
});

void test("entity delete requires a checked version before writing to the graph", async () => {
  const plugins = [createMemoryGraphStorage(), createGraph()];
  const grants = Object.fromEntries(
    plugins.map(({ manifest: m }) => [m.id, { read: m.requires, provide: m.provides }]),
  );
  const kernel = createKernel({ plugins, grants });
  await kernel.start();
  try {
    const fact = { kind: "node", value: { id: "target", entityType: "fixture", version: 1 } };
    const row = { id: "node:target", fact, validFrom: "2026-01-01T00:00:00Z" };
    const seed = await kernel.use(graphStorage, (storage) =>
      storage.transaction(scope, signal, (tx) => tx.upsert([row])),
    );
    assert.equal(seed.outcome, "committed");
    await kernel.use(graph, async (backend) => {
      const remove = deleteEntity(
        { graph: backend, signal, scope: () => scope, now: () => "2027-01-01" },
        { prefix: "fixture" },
      );
      const input = { id: "target", requestId: "delete" };
      for (const expectedVersion of [undefined, "1", 0, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
        assert.throws(() => remove({ ...input, expectedVersion }, { scope, signal }), /Invalid expectedVersion/);
      }
      assert.equal((await remove({ ...input, expectedVersion: 1 }, { scope, signal })).outcome, "committed");
      assert.deepEqual((await backend.read(scope, { ids: [row.id] }, signal)).items, []);
    });
  } finally {
    await kernel.stop();
  }
});

for (const [template, expected] of [
  [
    "product-management",
    ["adr.delete", "diagram.delete", "rule.delete", "statement.delete", "use-case.delete", "user-journey.delete"],
  ],
  ["dev-workspace", ["adr.delete", "diagram.delete"]],
] as const) {
  void test(`delete registration in ${template}`, async () => {
    const { plugins, providers, grants } = buildEntityWiring(() => scope, template);
    const fixture = [createMemoryGraphStorage(), createGraph(), ...plugins];
    const kernel = createKernel({
      plugins: fixture,
      inspectExtensions: ({ name }) =>
        providers.some(({ token }) => token.name === name) ? entityExtensions : undefined,
      grants: {
        ...grants,
        ...Object.fromEntries(
          fixture.slice(0, 2).map(({ manifest: m }) => [m.id, { read: m.requires, provide: m.provides }]),
        ),
      },
    });
    await kernel.start();
    try {
      const descriptors = await Promise.all(
        providers.map(async ({ token, prefix }) => ({
          prefix,
          operations: await kernel.use<OperationProvider, readonly EntityOperationSpec[]>(token, (p) => p.operations),
        })),
      );
      const operations = descriptors.flatMap((provider) => provider.operations);
      assert.ok(
        descriptors.find(({ prefix }) => prefix === "task")?.operations.some((op) => op.recordAction === "update"),
      );
      assert.deepEqual(
        operations
          .filter((op) => op.recordAction === "delete")
          .map((op) => op.name)
          .sort(),
        expected,
      );
    } finally {
      await kernel.stop();
    }
  });
}
