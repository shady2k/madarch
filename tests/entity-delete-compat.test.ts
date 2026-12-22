import assert from "node:assert/strict";
import { test } from "node:test";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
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

for (const [template, expected] of [
  [
    "product-management",
    ["adr.delete", "diagram.delete", "document.delete", "rule.delete", "statement.delete", "use-case.delete"],
  ],
  ["dev-workspace", ["adr.delete", "diagram.delete"]],
] as const) {
  void test(`delete registration in ${template}`, async () => {
    const { plugins, providers, grants } = buildEntityWiring(() => scope, template);
    const fixture = [createMemoryGraphStorage(), createGraph(), ...plugins];
    const kernel = createKernel({
      plugins: fixture,
      grants: {
        ...grants,
        ...Object.fromEntries(
          fixture.slice(0, 2).map(({ manifest }) => [
            manifest.id,
            {
              read: manifest.requires,
              provide: manifest.provides,
            },
          ]),
        ),
      },
    });
    await kernel.start();
    try {
      const names = (
        await Promise.all(
          providers.map(({ token }) =>
            kernel.use<OperationProvider, string[]>(token, (p) => p.operations.map((op) => op.name)),
          ),
        )
      ).flat();
      assert.ok(names.includes("task.update"));
      assert.deepEqual(names.filter((name) => name.endsWith(".delete")).sort(), expected);
    } finally {
      await kernel.stop();
    }
  });
}
