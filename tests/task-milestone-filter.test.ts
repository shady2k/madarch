import assert from "node:assert/strict";
import { test } from "node:test";
import { createEntityMilestone, entityMilestone } from "../plugins/entity/milestone/src/index.ts";
import { createEntityTask, entityTask } from "../plugins/entity/task/src/index.ts";
import { resolveScope, withOperations } from "./wiki-data-operations.ts";

type Entity = { id: string };
type Write = { value: { entity: Entity } };
type List = { items: Entity[]; total: number };
type Relation = { relationType: string; toId: string; active: boolean };

type Invoke = <T = unknown>(name: string, input: unknown) => Promise<T>;

async function seed(invoke: Invoke): Promise<string> {
  const milestone = async (identifier: string) => {
    const result = await invoke<Write>("milestone.create", { requestId: identifier, identifier, name: identifier });
    return result.value.entity.id;
  };
  const target = await milestone("target");
  const other = await milestone("other");
  for (const id of ["task-a", "task-b", "task-c", "task-d", "task-e", "task-f"]) {
    await invoke("task.create", { requestId: id, id, title: id });
  }
  const relate = (fromId: string, toId: string, relationType = "partOf", action = "link") =>
    invoke(`task.relation.${action}`, { requestId: `${fromId}-${action}`, fromId, toId, relationType });
  await relate("task-a", other);
  await relate("task-b", target);
  await relate("task-c", "task-a", "depends_on");
  await relate("task-d", target);
  await relate("task-e", target);
  await relate("task-e", target, "partOf", "unlink");
  await relate("task-f", target);
  return target;
}

async function assertMilestoneFilters(invoke: Invoke): Promise<void> {
  const target = await seed(invoke);
  const { outgoing } = await invoke<{ outgoing: Relation[] }>("task.get", { id: "task-b" });
  assert.equal(outgoing.length, 1);
  const [link] = outgoing;
  assert.ok(link);
  assert.equal(link.relationType, "partOf");
  assert.equal(link.toId, target);
  assert.equal(link.active, true);
  const relations = await invoke<{ items: Relation[]; total: number }>("task.relation.list", {
    entityId: "task-b",
    relationType: "partOf",
    direction: "out",
  });
  assert.deepEqual(relations, { items: outgoing, total: 1 });

  const page = async (input: object) => {
    const { total, items } = await invoke<List>("task.list", input);
    return { total, items: items.map(({ id }) => id) };
  };
  assert.deepEqual(await page({ partOf: target, limit: 2, offset: 0 }), { items: ["task-b", "task-d"], total: 3 });
  assert.deepEqual(await page({ relatedTo: target, limit: 2, offset: 2 }), { items: ["task-f"], total: 3 });
  assert.deepEqual(await page({ relatedTo: "task-a", relationType: "depends_on" }), {
    items: ["task-c"],
    total: 1,
  });
  assert.deepEqual(await page({ partOf: "missing" }), { items: [], total: 0 });
  await assertInvalidRelationFilters(invoke, target);
}

async function assertInvalidRelationFilters(invoke: Invoke, target: string): Promise<void> {
  for (const input of [
    { relatedTo: target, relationType: "decides" },
    { partOf: target, relatedTo: target },
    { partOf: target, relationType: "depends_on" },
    { relationType: "partOf" },
  ]) {
    await assert.rejects(invoke("task.list", input), /Invalid input/, JSON.stringify(input));
  }
}

void test("task operations expose active milestone links and filter before paginating", () =>
  withOperations(
    [
      ["task", entityTask, createEntityTask({ resolveScope })],
      ["milestone", entityMilestone, createEntityMilestone({ resolveScope })],
    ],
    assertMilestoneFilters,
  ));
