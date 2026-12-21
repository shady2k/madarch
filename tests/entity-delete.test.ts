import assert from "node:assert/strict";
import { test } from "node:test";
import { createEntityUseCase, entityUseCase } from "../plugins/entity/use-case/src/index.ts";
import { resolveScope, withOperations } from "./wiki-data-operations.ts";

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
