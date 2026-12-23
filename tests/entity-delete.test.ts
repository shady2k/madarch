import assert from "node:assert/strict";
import { test } from "node:test";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { write } from "../plugins/data/graph/src/write.ts";
import { createEntityTask, entityTask } from "../plugins/entity/task/src/index.ts";
import { createMemoryGraphStorage } from "../plugins/storage/graph-memory/src/index.ts";
import { createEntityUseCase, entityUseCase } from "../plugins/entity/use-case/src/index.ts";
import { resolveScope, withOperations } from "./wiki-data-operations.ts";

function parseLegacy(schema: object, input: unknown): unknown {
  if (!("parse" in schema) || typeof schema.parse !== "function") throw new Error("Expected legacy schema");
  return (schema.parse as (input: unknown) => unknown).call(schema, input);
}

function exampleContext() {
  return {
    principal: { id: exampleScope.subject },
    workspaceId: exampleScope.graphId,
    revision: exampleScope.revision,
    opaque: null,
    signal: new AbortController().signal,
  };
}
void test("use-case.delete is versioned, idempotent and hides the revoked record", () =>
  withOperations([["use-case", entityUseCase, createEntityUseCase({ resolveScope })]], async (invoke) => {
    const { value } = await invoke<{ value: { entity: { id: string } } }>("use-case.create", {
      identifier: "UC-1",
      name: "Check in",
      requestId: "create",
    });
    const { id } = value.entity;
    const input = { id, requestId: "delete", expectedVersion: 1 };
    assert.deepEqual(await invoke("use-case.delete", input), { outcome: "committed" });
    assert.deepEqual(await invoke("use-case.delete", input), { outcome: "committed" });
    assert.deepEqual(await invoke("use-case.delete", { ...input, requestId: "other" }), {
      outcome: "rolled_back",
      conflict: "version",
    });
    assert.equal(await invoke("use-case.get", { id }), null);
    assert.deepEqual(await invoke("use-case.list", {}), { items: [], total: 0 });
  }));

void test("delete rejects auxiliary fields, stale versions and both directions of live links", () =>
  withOperations([["use-case", entityUseCase, createEntityUseCase({ resolveScope })]], async (invoke) => {
    const create = async (identifier: string) =>
      (
        await invoke<{ value: { entity: { id: string } } }>("use-case.create", {
          identifier,
          name: identifier,
          requestId: identifier,
        })
      ).value.entity.id;
    const [fromId, toId] = await Promise.all([create("UC-from"), create("UC-to")]);
    const relation = { fromId, toId, relationType: "refines" };
    await invoke("use-case.relation.link", { ...relation, requestId: "link" });
    const input = { id: fromId, requestId: "delete", expectedVersion: 1 };
    await assert.rejects(() => invoke("use-case.delete", { ...input, force: true }), /Invalid input/);
    await assert.rejects(() => invoke("use-case.delete", { ...input, expectedVersion: undefined }), /Invalid input/);
    assert.deepEqual(await invoke("use-case.delete", { ...input, expectedVersion: 2 }), {
      outcome: "rolled_back",
      conflict: "version",
    });
    for (const id of [fromId, toId])
      assert.deepEqual(await invoke("use-case.delete", { ...input, id }), {
        outcome: "rolled_back",
        conflict: "relations",
      });
    await invoke("use-case.relation.unlink", { ...relation, requestId: "unlink" });
    assert.deepEqual(await invoke("use-case.delete", input), { outcome: "committed" });
  }));

void test("delete rejects an ID belonging to a different entity type", () =>
  withOperations(
    [
      ["use-case", entityUseCase, createEntityUseCase({ resolveScope })],
      ["task", entityTask, createEntityTask({ resolveScope })],
    ],
    async (invoke) => {
      const { value } = await invoke<{ value: { entity: { id: string } } }>("task.create", {
        title: "Keep this task",
        requestId: "create-task",
      });
      const { id } = value.entity;
      assert.deepEqual(await invoke("use-case.delete", { id, requestId: "delete", expectedVersion: 1 }), {
        outcome: "rolled_back",
        conflict: "version",
      });
      assert.ok(await invoke("task.get", { id }));
    },
  ));

void test("delete fails closed when storage cannot check relations", async () => {
  const entity = { id: "uc", entityType: "use-case", version: 1 };
  const row = { id: "node:uc", fact: { kind: "node", value: entity }, validFrom: "1970-01-01T00:00:00Z" };
  const unexpected = (): never => {
    throw new Error("Delete must not write unless relations are checked");
  };
  const apply = write({
    read: unexpected,
    async transaction(_scope, _signal, work) {
      await work({
        getByIds: () => Promise.resolve([row]),
        receipt: () => Promise.resolve(undefined),
        upsert: unexpected,
        record: unexpected,
      });
      return { outcome: "committed" };
    },
  });
  const scope = { graphId: "fixture", subject: "fixture", revision: "1" };
  assert.deepEqual(
    await apply(scope, "delete", [], new AbortController().signal, {
      id: entity.id,
      entityType: entity.entityType,
      expectedVersion: entity.version,
    }),
    { outcome: "rolled_back", conflict: "relations" },
  );
});

const exampleScope = { graphId: "fixture", subject: "fixture", revision: "1" };
void test("use-case.delete publishes a writable example and ignores edge facts with null values", async () => {
  const validFrom = "1970-01-01T00:00:00Z";
  const items = [
    {
      id: "node:entity-id-from-get",
      validFrom,
      fact: { kind: "node", value: { id: "entity-id-from-get", entityType: "use-case", version: 1 } },
    },
    { id: "edge:missing-value", validFrom, fact: { kind: "edge", value: null } },
  ];
  const plugins = [
    createMemoryGraphStorage({ graphId: exampleScope.graphId, items }),
    createGraph(),
    createEntityUseCase({ resolveScope }),
  ];
  const grants = Object.fromEntries(
    plugins.map(({ manifest }) => [manifest.id, { read: manifest.requires, provide: manifest.provides }]),
  );
  const kernel = createKernel({ plugins, grants });
  await kernel.start();
  try {
    await kernel.use(entityUseCase, async (provider) => {
      const op = provider.operations.find((candidate) => candidate.name === "use-case.delete");
      assert.ok(op);
      assert.equal(op.permission, "use-case.write");
      assert.equal(op.mode, "write");
      assert.ok(op.inputDescription?.trim());
      assert.deepEqual(await op.handler(parseLegacy(op.inputSchema, op.inputExample), exampleContext()), {
        outcome: "committed",
      });
    });
  } finally {
    await kernel.stop();
  }
});
