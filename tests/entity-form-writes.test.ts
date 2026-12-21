import assert from "node:assert/strict";
import { test } from "node:test";
import { createRequestId, invokeFormWrite, type UiComponentContext } from "../packages/contracts/ui/src/index.ts";
import { createEntityTask, entityTask } from "../plugins/entity/task/src/index.ts";
import { checkCreate } from "../plugins/view/collection/src/check-create.ts";
import { buildCreateInput, parseEntitySchema } from "../plugins/view/collection/src/schema-form.ts";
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

void test("create reconciliation reads the public key resolver or collection without submitting a write", async () => {
  const schema = { prefix: "milestone", key: ["identifier"], ownerKey: undefined };
  const input = { requestId: "create", identifier: "M-12", name: "Draft" };
  for (const result of [null, { entity: { id: "found" } }]) {
    const keyed = readContext((name, key) => {
      assert.equal(name, "milestone.resolve");
      assert.deepEqual(key, { identifier: "M-12" });
      return Promise.resolve(result);
    });
    assert.equal(await checkCreate(keyed, schema, input), result ? "create-present" : "create-absent");
  }
  const listSchema = { prefix: "task", key: [], ownerKey: undefined };
  for (const items of [[], [{ title: "Draft" }]]) {
    const legacy = readContext((name) => {
      assert.equal(name, "task.list");
      return Promise.resolve({ items, total: items.length });
    });
    assert.equal(
      await checkCreate(legacy, listSchema, { requestId: "create", title: "Draft" }),
      items.length ? "create-present" : "create-unconfirmed",
    );
  }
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
    const result = await invoke<{ outcome: string }>("task.update", { requestId: "update", id, patch });
    assert.equal(result.outcome, "committed");
    assert.deepEqual((await get()).entity.tags, []);
    assert.equal((await get()).entity.title, "Task");
  }));

void test("write request IDs are unique without secure-context browser crypto", (t) => {
  const cryptoDescriptor = Object.getOwnPropertyDescriptor(globalThis, "crypto");
  assert.ok(cryptoDescriptor);
  t.after(() => {
    Object.defineProperty(globalThis, "crypto", cryptoDescriptor);
  });
  const source = globalThis.crypto;
  Object.defineProperty(globalThis, "crypto", {
    value: { getRandomValues: source.getRandomValues.bind(source) },
    configurable: true,
  });
  const ids = Array.from({ length: 16 }, createRequestId);
  Object.defineProperty(globalThis, "crypto", { value: undefined, configurable: true });
  ids.push(...Array.from({ length: 16 }, createRequestId));
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.every((id) => id.length > 0));
});

void test("only explicit commit or a legacy entity confirms a form write", async () => {
  for (const receipt of [null, {}, { outcome: "unknown" }, { entity: {} }]) {
    assert.equal(await invokeFormWrite(() => Promise.resolve(receipt)), "unknown");
  }
  assert.equal(await invokeFormWrite(() => Promise.reject(new Error("connection lost"))), "unknown");
  for (const receipt of [{ outcome: "committed" }, { entity: { id: "legacy" } }]) {
    assert.equal(await invokeFormWrite(() => Promise.resolve(receipt)), "committed");
  }
  assert.equal(await invokeFormWrite(() => Promise.resolve({ outcome: "rolled_back" })), "rolled_back");
});

void test("lost task.create response can be reconciled by the exact submitted ID", () =>
  withOperations([["task", entityTask, createEntityTask({ resolveScope })]], async (invoke) => {
    const schema = parseEntitySchema("task", await invoke("task.schema", {}));
    const input = buildCreateInput(schema, { title: "Same title" });
    const context = readContext(invoke);
    await invoke("task.create", { requestId: "other", id: "unrelated", title: "Same title" });
    assert.equal(await checkCreate(context, schema, input), "create-absent");
    const result = await invokeFormWrite(async () => {
      await invoke("task.create", input);
      throw new Error("connection lost");
    });
    assert.equal(result, "unknown");
    assert.equal(await checkCreate(context, schema, input), "create-present");
    const list = await invoke<{ items: { id: string }[] }>("task.list", {});
    assert.deepEqual(list.items.map(({ id }) => id).sort(), [input.id, "unrelated"]);
  }));
