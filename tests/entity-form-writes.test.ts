import { createEntityService, entityService } from "../plugins/entity/service/src/index.ts";
import { createEntityDiagram, entityDiagram } from "../plugins/entity/diagram/src/index.ts";
import { createEntityComponent, entityComponent } from "../plugins/entity/component/src/index.ts";
import { createEntityAdr, entityAdr } from "../plugins/entity/adr/src/index.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { UiComponentContext } from "../packages/contracts/ui/src/index.ts";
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

type EntityReceipt = { outcome: string; value: { entity: { id: string; version: number } } };
void test("versioned ADR, component and diagram edits replay and protect newer changes", () =>
  withOperations(
    [
      ["adr", entityAdr, createEntityAdr({ resolveScope })],
      ["component", entityComponent, createEntityComponent({ resolveScope })],
      ["diagram", entityDiagram, createEntityDiagram({ resolveScope })],
      ["service", entityService, createEntityService({ resolveScope })],
    ],
    async (call) => {
      const service = await call<EntityReceipt>("service.create", { requestId: "s", name: "core" });
      const cases = [
        ["adr", { title: "ADR", context: "C", decision: "D" }],
        ["component", { title: "Component", name: "core", componentKind: "plugin", ownerId: service.value.entity.id }],
        ["diagram", { title: "Diagram", format: "mermaid", content: "graph TD;A" }],
      ] as const;
      for (const [kind, data] of cases) {
        const {
          value: {
            entity: { id, version },
          },
        } = await call<EntityReceipt>(`${kind}.create`, { requestId: kind, ...data });
        const input = { requestId: `guarded-${kind}`, id, expectedVersion: version, patch: { title: "Draft" } };
        const written = await call<EntityReceipt>(`${kind}.update`, input);
        assert.equal(written.outcome, "committed");
        await call(`${kind}.update`, { requestId: `legacy-${kind}`, id, patch: { title: "Other" } });
        assert.deepEqual(await call(`${kind}.update`, input), written);
        assert.deepEqual(await call(`${kind}.update`, { ...input, requestId: `stale-${kind}` }), {
          outcome: "rolled_back",
          conflict: "version",
        });
      }
    },
  ));

void test("a protected deterministic ADR edit records and replays the unchanged entity", () =>
  withOperations([["adr", entityAdr, createEntityAdr({ resolveScope })]], async (call) => {
    const id = "deterministic-adr";
    const initial = await call<EntityReceipt>("adr.create", {
      id,
      requestId: "create",
      title: "Original",
      context: "C",
      decision: "D",
      fillMode: "deterministic",
    });
    const update = { id, requestId: "agent-edit", expectedVersion: 1, patch: { title: "Draft", fillMode: "agent" } };
    const expected = { outcome: "committed", value: { entity: initial.value.entity, unchanged: true } };
    assert.deepEqual(await call("adr.update", update), expected);
    assert.deepEqual((await call<{ entity: unknown }>("adr.get", { id })).entity, initial.value.entity);
    await call("adr.update", { id, requestId: "other-edit", patch: { title: "Other" } });
    assert.deepEqual(await call("adr.update", update), expected);
    const { entity } = await call<{ entity: { title: string; version: number } }>("adr.get", { id });
    assert.equal(entity.title, "Other");
    assert.equal(entity.version, 2);
  }));
