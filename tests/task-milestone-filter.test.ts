import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { graph } from "../packages/contracts/graph/src/index.ts";
import { operations } from "../packages/contracts/operations/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createEntityMilestone, entityMilestone } from "../plugins/entity/milestone/src/index.ts";
import { createEntityOpenQuestion, entityOpenQuestion } from "../plugins/entity/open-question/src/index.ts";
import { createEntityRule, entityRule } from "../plugins/entity/rule/src/index.ts";
import { createEntityRequirement, entityRequirement } from "../plugins/entity/requirement/src/index.ts";
import { createEntityTask, entityTask } from "../plugins/entity/task/src/index.ts";
import { TASK_TYPE_RULE } from "../plugins/entity/task/src/spec.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createMemoryGraph, createTestHost } from "./dev-workspace-graph.ts";
import { resolveScope, withOperations } from "./wiki-data-operations.ts";

type Entity = { id: string };
type Write = { value: { entity: Entity } };
type List = { items: Entity[]; total: number };
type Relation = { relationType: string; toId: string; active: boolean };

type Invoke = <T = unknown>(name: string, input: unknown) => Promise<T>;

async function seedNonWork(invoke: Invoke, target: string): Promise<void> {
  const oq = await invoke<Write>("open-question.create", {
    requestId: "oq-1",
    identifier: "OQ-1",
    title: "Open question",
    context: "Not a task",
    status: "open",
  });
  await invoke("open-question.relation.link", {
    requestId: "oq-1-link",
    fromId: oq.value.entity.id,
    toId: target,
    relationType: "partOf",
  });
  const rule = await invoke<Write>("rule.create", {
    requestId: "rule-1",
    identifier: "RULE-1",
    statement: "Rule statement",
    rationale: "Not a task",
    status: "active",
  });
  await invoke("rule.relation.link", {
    requestId: "rule-1-link",
    fromId: rule.value.entity.id,
    toId: target,
    relationType: "partOf",
  });
}

async function seed(invoke: Invoke): Promise<string> {
  const causeId = (
    await invoke<Write>("requirement.create", {
      requestId: "task-cause",
      identifier: "FR-TASK-CAUSE",
      statement: "Task fixture requirement",
    })
  ).value.entity.id;
  const milestone = async (identifier: string) => {
    const result = await invoke<Write>("milestone.create", { requestId: identifier, identifier, name: identifier });
    return result.value.entity.id;
  };
  const target = await milestone("target");
  const other = await milestone("other");
  for (const id of ["task-a", "task-b", "task-c", "task-d", "task-e", "task-f"]) {
    await invoke("task.create", { causeId, requestId: id, id, title: id });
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
  await seedNonWork(invoke, target);
  return target;
}

async function assertMilestoneFilters(invoke: Invoke): Promise<void> {
  const target = await seed(invoke);
  const { outgoing } = await invoke<{ outgoing: Relation[] }>("task.get", { id: "task-b" });
  const membership = outgoing.filter((edge) => edge.relationType === "partOf");
  const [link] = membership;
  assert.ok(link);
  assert.equal(link.relationType, "partOf");
  assert.equal(link.toId, target);
  assert.equal(link.active, true);
  const relations = await invoke<{ items: Relation[]; total: number }>("task.relation.list", {
    entityId: "task-b",
    relationType: "partOf",
    direction: "out",
  });
  assert.deepEqual(relations, { items: membership, total: 1 });

  const page = async (input: object) => {
    const { total, items } = await invoke<List>("task.list", input);
    return { total, items: items.map(({ id }) => id) };
  };
  assert.deepEqual(await page({ partOf: target, limit: 2, offset: 0 }), { items: ["task-b", "task-d"], total: 3 });
  assert.deepEqual(await page({ milestone: target, limit: 2, offset: 0 }), { items: ["task-b", "task-d"], total: 3 });
  assert.deepEqual(await page({ milestone: target, limit: 2, offset: 2 }), { items: ["task-f"], total: 3 });
  assert.deepEqual(await page({ relatedTo: target, limit: 2, offset: 2 }), { items: ["task-f"], total: 3 });
  assert.deepEqual(await page({ relatedTo: "task-a", relationType: "depends_on" }), {
    items: ["task-c"],
    total: 1,
  });
  assert.deepEqual(await page({ partOf: "missing" }), { items: [], total: 0 });
  assert.deepEqual(await page({ milestone: "missing" }), { items: [], total: 0 });
  await assertInvalidRelationFilters(invoke, target);
}

async function assertInvalidRelationFilters(invoke: Invoke, target: string): Promise<void> {
  for (const input of [
    { relatedTo: target, relationType: "decides" },
    { partOf: target, relatedTo: target },
    { partOf: target, milestone: target },
    { milestone: target, relatedTo: target },
    { partOf: target, relationType: "depends_on" },
    { milestone: target, relationType: "depends_on" },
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
      ["open-question", entityOpenQuestion, createEntityOpenQuestion({ resolveScope })],
      ["rule", entityRule, createEntityRule({ resolveScope })],
      ["requirement", entityRequirement, createEntityRequirement({ resolveScope })],
    ],
    assertMilestoneFilters,
  ));

async function bootLegacyEdgeHarness() {
  const harness = createMemoryGraph("legacy-edge");
  const defs = [
    ["task", entityTask, createEntityTask],
    ["milestone", entityMilestone, createEntityMilestone],
  ] as const;
  const providers = defs.map(([prefix, token]) => ({ prefix, owner: prefix, token }));
  const perms = defs.flatMap(([prefix]) => [`${prefix}.read`, `${prefix}.write`]);
  const kernel = createKernel({
    plugins: [
      harness.plugin,
      ...defs.map(([, , create]) => create({ resolveScope })),
      createOperations({
        validator: createContractValidator(),
        host: createTestHost("alice", "legacy-edge", perms),
        providers,
      }),
    ],
    grants: {
      "memory-graph": { read: [], provide: [graph] },
      operations: { read: providers.map(({ token }) => token), provide: [operations] },
      "system.entity.task": {
        read: [graph],
        provide: [{ ...entityTask, extensions: [{ slot: "entity", id: TASK_TYPE_RULE.kind }] }],
      },
      "system.entity.milestone": { read: [graph], provide: [entityMilestone] },
    },
  });
  await kernel.start();
  return kernel;
}

void test("task.get and task.list retain versionless partOf edges until superseded", async () => {
  const kernel = await bootLegacyEdgeHarness();
  const invoke = <T>(name: string, input: unknown) =>
    kernel.use(operations, (api) => api.invoke(name, input)) as Promise<T>;
  const scope = { graphId: "legacy-edge", subject: "alice", revision: "1" };
  const signal = new AbortController().signal;
  try {
    const ms = await invoke<Write>("milestone.create", { requestId: "ms", identifier: "M-1", name: "M1" });
    const msId = ms.value.entity.id;
    await invoke("task.create", { causeId: "fixture-cause", requestId: "t1", id: "task-legacy", title: "Legacy task" });
    const edge = { id: `partOf:task-legacy:${msId}`, relationType: "partOf", fromId: "task-legacy", toId: msId };
    await kernel.use(graph, (g) =>
      g.apply(scope, "raw-edge-1", [{ kind: "edge", value: { ...edge, active: true } }], signal),
    );
    const got = await invoke<{ outgoing: Relation[] }>("task.get", { id: "task-legacy" });
    assert.deepEqual(
      got.outgoing
        .filter((item) => item.relationType === "partOf")
        .map(({ relationType, toId, active }) => ({ relationType, toId, active })),
      [{ relationType: "partOf", toId: msId, active: true }],
    );
    const listed = await invoke<List>("task.list", { milestone: msId, limit: 10, offset: 0 });
    assert.deepEqual([listed.total, listed.items.map(({ id }) => id)], [1, ["task-legacy"]]);
    await kernel.use(graph, (g) =>
      g.apply(scope, "raw-edge-2", [{ kind: "edge", value: { ...edge, active: false, version: 1 } }], signal),
    );
    assert.deepEqual(
      (await invoke<{ outgoing: Relation[] }>("task.get", { id: "task-legacy" })).outgoing.filter(
        (item) => item.relationType === "partOf",
      ),
      [],
    );
    assert.equal((await invoke<List>("task.list", { partOf: msId, limit: 10, offset: 0 })).total, 0);
  } finally {
    await kernel.stop();
  }
});
