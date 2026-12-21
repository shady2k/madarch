import assert from "node:assert/strict";
import { test } from "node:test";
import { writeOutcome, type UiComponentContext } from "../packages/contracts/ui/src/index.ts";
import { createEntityTask, entityTask } from "../plugins/entity/task/src/index.ts";
import { checkCreate } from "../plugins/view/collection/src/check-create.ts";
import { checkUpdate } from "../plugins/view/object-page/src/check-update.ts";
import { buildPatch, parseEditSchema } from "../plugins/view/object-page/src/schema-edit.ts";
import { resolveScope, withOperations } from "./wiki-data-operations.ts";

function readContext(invoke: UiComponentContext["invoke"]) {
  return {
    invoke,
    signal: new AbortController().signal,
    operations: [
      { name: "milestone.resolve", owner: "milestone", description: "", permission: "milestone.read" },
      {
        name: "task.list",
        owner: "task",
        description: "",
        permission: "task.read",
        collection: {
          space: "Tasks",
          label: "Tasks",
          columns: ["title"],
          detail: { operation: "task.get", idField: "id", inputField: "id", entityField: "entity" },
        },
      },
    ],
  };
}

void test("write receipts permit completion only for committed or legacy unwrapped responses", () => {
  assert.equal(writeOutcome({ outcome: "committed" }), "committed");
  assert.equal(writeOutcome({ outcome: "rolled_back" }), "rolled_back");
  assert.equal(writeOutcome({ outcome: "unknown" }), "unknown");
  assert.equal(writeOutcome({ outcome: "unexpected" }), "unknown");
  assert.equal(writeOutcome({ entity: {} }), "committed");
  assert.equal(writeOutcome(null), "committed");
});

void test("create reconciliation reads the public key resolver or collection without submitting a write", async () => {
  const keyed = readContext((name, input) => {
    assert.equal(name, "milestone.resolve");
    assert.deepEqual(input, { identifier: "M-12" });
    return Promise.resolve({ entity: { id: "found" } });
  });
  const legacy = readContext((name) => {
    assert.equal(name, "task.list");
    return Promise.resolve({ items: [], total: 0 });
  });
  assert.equal(await checkCreate(keyed, "milestone", { requestId: "create", identifier: "M-12" }), "create-present");
  assert.equal(await checkCreate(legacy, "task", { requestId: "create", title: "Draft" }), "create-unconfirmed");
});

void test("edit reconciliation distinguishes applied changes, unchanged state and a conflict", async () => {
  const original = { title: "Original", version: 1 };
  const patch = { title: "New" };
  const check = (entity: unknown) =>
    checkUpdate(
      readContext((name, input) => {
        assert.equal(name, "task.get");
        assert.deepEqual(input, { id: "task" });
        return Promise.resolve({ entity });
      }),
      "task",
      "task",
      original,
      patch,
    );
  assert.equal(await check({ title: "New", version: 2 }), "update-present");
  assert.equal(await check(original), "update-absent");
  assert.equal(await check({ title: "Other", version: 2 }), "update-conflict");
});

void test("clearing the last tag sends an empty array through task.update and persists it", () =>
  withOperations([["task", entityTask, createEntityTask({ resolveScope })]], async (invoke) => {
    const id = "tagged";
    await invoke("task.create", { requestId: "create", id, title: "Task", tags: ["last-tag"] });
    const get = () => invoke<{ entity: { tags: string[]; title: string } }>("task.get", { id });
    const { entity } = await get();
    const schema = parseEditSchema(await invoke("task.schema", {}));
    const patch = buildPatch(schema, entity, { tags: "", title: "" });
    assert.deepEqual(patch, { tags: [] });
    assert.equal(writeOutcome(await invoke("task.update", { requestId: "update", id, patch })), "committed");
    assert.deepEqual((await get()).entity.tags, []);
    assert.equal((await get()).entity.title, "Task");
  }));
