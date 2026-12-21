import assert from "node:assert/strict";
import { test } from "node:test";
import type { ApplyOutcome } from "../packages/contracts/graph/src/index.ts";
import { prepareUpdate } from "../plugins/view/object-page/src/check-update.ts";
import type { OperationProvider } from "../packages/contracts/operations/src/index.ts";
import type { Plugin, ServiceToken } from "../packages/plugin-api/src/index.ts";
import { createEntityMilestone, entityMilestone } from "../plugins/entity/milestone/src/index.ts";
import { createEntityRequirement, entityRequirement } from "../plugins/entity/requirement/src/index.ts";
import { createEntityStatement, entityStatement } from "../plugins/entity/statement/src/index.ts";
import { resolveScope, withOperations } from "./wiki-data-operations.ts";

type Fixture = readonly [
  ServiceToken<OperationProvider>,
  (o: { resolveScope: typeof resolveScope }) => Plugin,
  string,
  Record<string, unknown>,
];
type Invoke = <T = unknown>(name: string, input: unknown) => Promise<T>;
const fixtures = {
  requirement: [entityRequirement, createEntityRequirement, "type", { identifier: "REQ-1", statement: "Requirement" }],
  milestone: [entityMilestone, createEntityMilestone, "name", { identifier: "M-1" }],
  statement: [
    entityStatement,
    createEntityStatement,
    "text",
    {
      page: "home",
      name: "example",
      language: "en",
      order: 0,
      author: "fixture",
      authorKind: "person",
      availability: "available",
      support: "supported",
      acceptance: "proposed",
      freshness: "fresh",
    },
  ],
} satisfies Record<string, Fixture>;
type Prefix = keyof typeof fixtures;

async function create(invoke: Invoke, prefix: string, fields: Record<string, unknown>) {
  const receipt = await invoke<ApplyOutcome>(`${prefix}.create`, { requestId: `seed:${prefix}`, ...fields });
  assert.equal(receipt.outcome, "committed");
  const entity = receipt.value?.entity as Record<string, unknown> | undefined;
  assert.ok(entity && typeof entity.id === "string");
  return { ...entity, id: entity.id };
}

function withVersionedEntity(
  prefix: Prefix,
  run: (invoke: Invoke, entity: Awaited<ReturnType<typeof create>>, field: string) => Promise<void>,
) {
  const [token, plugin, field, fields] = fixtures[prefix];
  return withOperations([[prefix, token, plugin({ resolveScope })]], async (invoke) => {
    const entity = await create(invoke, prefix, { ...fields, [field]: "Original" });
    await run(invoke, entity, field);
  });
}

const conflict = { outcome: "rolled_back", conflict: "version" };
const invalidVersions = ["1", 0, 1.5, null, Number.MAX_SAFE_INTEGER + 1];

for (const prefix of ["requirement", "milestone", "statement"] as const) {
  void test(`${prefix}.update returns the original receipt on replay and rolls back a stale write`, () =>
    withVersionedEntity(prefix, async (invoke, { id }, field) => {
      const write = (input: unknown) => invoke<ApplyOutcome>(`${prefix}.update`, input);
      const input = { requestId: "update", id, expectedVersion: 1, patch: { [field]: "Other" } };
      const saved = await write(input);
      assert.equal(saved.outcome, "committed");
      const updated = saved.value?.entity as Record<string, unknown> | undefined;
      assert.ok(updated);
      assert.equal(updated.version, 2);
      assert.equal(updated[field], "Other");
      assert.deepEqual(await write(input), saved);
      assert.deepEqual(await write({ ...input, requestId: "stale", patch: { [field]: "Draft" } }), conflict);
      assert.deepEqual(await write({ ...input, requestId: "missing", id: "missing" }), conflict);
      const { entity } = await invoke<{ entity: Record<string, unknown> }>(`${prefix}.get`, { id });
      assert.equal(entity[field], "Other");
      assert.equal(entity.version, 2);
    }));

  void test(`${prefix}.update rejects invalid expected versions`, () =>
    withVersionedEntity(prefix, async (invoke, { id }, field) => {
      for (const [index, expectedVersion] of invalidVersions.entries()) {
        const input = { requestId: `invalid-${String(index)}`, id, expectedVersion, patch: { [field]: "Draft" } };
        await assert.rejects(() => invoke(`${prefix}.update`, input), /Operation failed/);
      }
      const { entity } = await invoke<{ entity: Record<string, unknown> }>(`${prefix}.get`, { id });
      assert.equal(entity[field], "Original");
      assert.equal(entity.version, 1);
    }));
}

void test("prepareUpdate requires a valid version even for an unregistered prefix", () => {
  const patch = { name: "Draft" };
  for (const version of [undefined, ...invalidVersions])
    assert.equal(prepareUpdate("custom-entity", "id", version, patch), null);
  assert.equal(
    prepareUpdate("custom-entity", "id", Number.MAX_SAFE_INTEGER, patch)?.expectedVersion,
    Number.MAX_SAFE_INTEGER,
  );
});
