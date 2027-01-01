import { z } from "zod";
import { graphRow } from "../packages/contracts/graph/src/index.ts";
import {
  defineEntityTestOperation,
  entityDetailWithEdgesReply,
  entityPageWithTotalReply,
  entityWriteReply,
  type EntityCall,
} from "../test-support/entity-test-operations.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { operations, type Operations } from "../packages/contracts/operations/src/index.ts";
import { createEntityAdr, entityAdr } from "../plugins/entity/adr/src/index.ts";
import { ADR_TYPE_RULE } from "../plugins/entity/adr/src/spec.ts";
import { createEntityTask, entityTask } from "../plugins/entity/task/src/index.ts";
import { TASK_TYPE_RULE } from "../plugins/entity/task/src/spec.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createMemoryGraph, createTestHost } from "./dev-workspace-graph.ts";

const taskCreate = defineEntityTestOperation("task.create", entityWriteReply);
const taskUpdate = defineEntityTestOperation("task.update", entityWriteReply);
const taskSchema = defineEntityTestOperation("task.schema", z.object({ pluginId: z.string(), entityType: z.string() }));
const taskList = defineEntityTestOperation("task.list", entityPageWithTotalReply);
const taskGet = defineEntityTestOperation("task.get", entityDetailWithEdgesReply);
const taskSearch = defineEntityTestOperation("task.search", entityPageWithTotalReply);
const taskRelations = defineEntityTestOperation(
  "task.relation.list",
  graphRow.and(z.object({ items: graphRow.array(), total: z.number() })),
);
const taskSummary = defineEntityTestOperation(
  "task.summary",
  z.object({ total: z.number(), activeRelationsByType: z.record(z.string(), z.number()) }),
);
const adrCreate = defineEntityTestOperation("adr.create", entityWriteReply);
const adrLink = defineEntityTestOperation("adr.relation.link", graphRow);
const adrGet = defineEntityTestOperation("adr.get", entityDetailWithEdgesReply);

const resolveScope = (ctx: { workspaceId: string; principal: { id: string }; revision: string }) => ({
  graphId: ctx.workspaceId,
  subject: ctx.principal.id,
  revision: ctx.revision,
});

const taskBinding = { token: entityTask, owner: "task", prefix: "task" };
const adrBinding = { token: entityAdr, owner: "adr", prefix: "adr" };

function operationOwners(ops: Operations) {
  const descriptors = ops.describeAll?.();
  assert.ok(descriptors);
  return new Set(descriptors.map(({ owner }) => owner));
}

async function boot(graphHarness: ReturnType<typeof createMemoryGraph>, enableAdr: boolean, tick: { value: number }) {
  const perms = enableAdr ? ["task.read", "task.write", "adr.read", "adr.write"] : ["task.read", "task.write"];
  const host = createTestHost("alice", "graph-toggle", perms);
  const now = () => `2026-12-19T20:00:${String(tick.value++).padStart(2, "0")}.000Z`;
  const plugins = [
    graphHarness.plugin,
    createEntityTask({ resolveScope, now }),
    ...(enableAdr ? [createEntityAdr({ resolveScope, now })] : []),
    createOperations({
      validator: createContractValidator(),
      host,
      providers: enableAdr ? [taskBinding, adrBinding] : [taskBinding],
    }),
  ];
  const grants = {
    "memory-graph": { read: [], provide: [{ name: "graph", version: "1.0.0" }] },
    "system.entity.task": {
      read: [{ name: "graph", version: "1.0.0" }],
      provide: [{ ...entityTask, extensions: [{ slot: "entity", id: TASK_TYPE_RULE.kind }] }],
    },
    ...(enableAdr
      ? {
          "system.entity.adr": {
            read: [{ name: "graph", version: "1.0.0" }],
            provide: [{ ...entityAdr, extensions: [{ slot: "entity", id: ADR_TYPE_RULE.kind }] }],
          },
        }
      : {}),
    operations: { read: [entityTask, entityAdr], provide: [operations] },
  };
  const kernel = createKernel({ plugins, grants });
  await kernel.start();
  const listOps = () => kernel.use(operations, (ops: Operations) => ops.list());
  const listOwners = () => kernel.use(operations, operationOwners);
  const call: EntityCall = (operation, input) => kernel.use(operations, (ops) => operation.call(ops, input));
  return { kernel, listOps, listOwners, call };
}

async function phaseTaskOnly(
  graphHarness: ReturnType<typeof createMemoryGraph>,
  tick: { value: number },
): Promise<void> {
  const env = await boot(graphHarness, false, tick);
  try {
    const names = await env.listOps();
    assert.ok(names.includes(taskCreate.name) && names.includes(taskSchema.name));
    const owners = await env.listOwners();
    assert.equal(
      [adrBinding.owner, "diagram", "component"].some((owner) => owners.has(owner)),
      false,
    );
    const schema = await env.call(taskSchema, {});
    assert.deepEqual(
      { pluginId: schema.pluginId, entityType: schema.entityType },
      { pluginId: "system.entity.task", entityType: "task" },
    );
    await env.call(taskCreate, {
      causeId: "fixture-cause",
      requestId: "t-c1",
      id: "tsk-1",
      title: "Ship plugin split",
      priority: "high",
    });
    await env.call(taskUpdate, { requestId: "t-u1", id: "tsk-1", patch: { status: "in_progress" } });
    const list = await env.call(taskList, { status: "in_progress" });
    assert.equal(list.total, 1);
    assert.equal(list.items[0]?.version, 2);
  } finally {
    await env.kernel.stop();
  }
}

async function assertTaskIdCollision(call: Awaited<ReturnType<typeof boot>>["call"]): Promise<void> {
  await assert.rejects(
    () =>
      call(taskCreate, {
        causeId: "fixture-cause",
        requestId: "t-dup",
        id: "adr-1",
        title: "Cross-plugin collision",
      }),
    /Operation failed/,
  );
}

async function phaseAddAdrAndLink(
  graphHarness: ReturnType<typeof createMemoryGraph>,
  tick: { value: number },
): Promise<void> {
  const env = await boot(graphHarness, true, tick);
  try {
    const names = await env.listOps();
    assert.ok(names.includes(taskGet.name) && names.includes(adrCreate.name) && names.includes(adrLink.name));
    await env.call(adrCreate, {
      requestId: "a-c1",
      id: "adr-1",
      title: "Independent entity plugins",
      status: "accepted",
      context: "Monolith blocked toggling",
      decision: "Split into four entity plugins",
      consequences: "Unique decision note",
    });
    await assertTaskIdCollision(env.call);
    await env.call(adrLink, { requestId: "l-1", relationType: "decides", fromId: "adr-1", toId: "tsk-1" });
    const adrView = await env.call(adrGet, { id: "adr-1" });
    const taskView = await env.call(taskGet, { id: "tsk-1" });
    assert.deepEqual(
      adrView.outgoing.map((e) => e.id),
      ["decides:adr-1:tsk-1"],
    );
    assert.deepEqual(
      taskView.incoming.map((e) => e.id),
      ["decides:adr-1:tsk-1"],
    );
  } finally {
    await env.kernel.stop();
  }
}

async function phaseDisableAdrPreservesTaskAndLinks(
  graphHarness: ReturnType<typeof createMemoryGraph>,
  tick: { value: number },
): Promise<void> {
  const env = await boot(graphHarness, false, tick);
  try {
    const owners = await env.listOwners();
    assert.equal(owners.has(adrBinding.owner), false);
    const taskView = await env.call(taskGet, { id: "tsk-1" });
    assert.equal(taskView.entity.status, "in_progress");
    assert.deepEqual(
      taskView.incoming.map((e) => e.id),
      ["decides:adr-1:tsk-1"],
    );
    const rels = await env.call(taskRelations, { entityId: "tsk-1", direction: "in" });
    assert.equal(rels.total, 1);
    const summary = await env.call(taskSummary, {});
    assert.equal(summary.total, 1);
    assert.equal(summary.activeRelationsByType["decides"], 1);
    const leaked = await env.call(taskSearch, { query: "Unique decision note" });
    assert.equal(leaked.total, 0);
    await env.call(taskUpdate, { requestId: "t-u2", id: "tsk-1", patch: { status: "in_review" } });
    const after = await env.call(taskGet, { id: "tsk-1" });
    assert.equal(after.entity.status, "in_review");
    assert.equal(after.entity.version, 3);
    assert.deepEqual(
      after.incoming.map((e) => e.id),
      ["decides:adr-1:tsk-1"],
    );
  } finally {
    await env.kernel.stop();
  }
}

async function phaseReenableAdrIntact(
  graphHarness: ReturnType<typeof createMemoryGraph>,
  tick: { value: number },
): Promise<void> {
  const env = await boot(graphHarness, true, tick);
  try {
    const adrView = await env.call(adrGet, { id: "adr-1" });
    assert.equal(adrView.entity.title, "Independent entity plugins");
    assert.deepEqual(
      adrView.outgoing.map((e) => e.id),
      ["decides:adr-1:tsk-1"],
    );
  } finally {
    await env.kernel.stop();
  }
}

void describe("independent entity plugin toggle lifecycle", () => {
  void it("runs task only, adds adr and links, disables adr without losing data or links, and re-enables", async () => {
    const graphHarness = createMemoryGraph("graph-toggle");
    const tick = { value: 0 };
    await phaseTaskOnly(graphHarness, tick);
    await phaseAddAdrAndLink(graphHarness, tick);
    await phaseDisableAdrPreservesTaskAndLinks(graphHarness, tick);
    await phaseReenableAdrIntact(graphHarness, tick);
  });
});
