import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { operations, type Operations } from "../packages/contracts/operations/src/index.ts";
import { createEntityAdr, entityAdr } from "../plugins/entity/adr/src/index.ts";
import { ADR_TYPE_RULE, type AdrEntity } from "../plugins/entity/adr/src/spec.ts";
import { createEntityTask, entityTask } from "../plugins/entity/task/src/index.ts";
import { TASK_TYPE_RULE, type TaskEntity } from "../plugins/entity/task/src/spec.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createMemoryGraph, createTestHost } from "./dev-workspace-graph.ts";

interface EdgeView {
  readonly id: string;
  readonly relationType: string;
  readonly fromId: string;
  readonly toId: string;
  readonly active: boolean;
}

interface EntityView<T> {
  readonly entity: T;
  readonly outgoing: readonly EdgeView[];
  readonly incoming: readonly EdgeView[];
}

interface ListView<T> {
  readonly items: readonly T[];
  readonly total: number;
}

const resolveScope = (ctx: { workspaceId: string; principal: { id: string }; revision: string }) => ({
  graphId: ctx.workspaceId,
  subject: ctx.principal.id,
  revision: ctx.revision,
});

const taskBinding = { token: entityTask, owner: "task", prefix: "task" };
const adrBinding = { token: entityAdr, owner: "adr", prefix: "adr" };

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
  const call = <T>(name: string, input: unknown) =>
    kernel.use(operations, (ops: Operations) => ops.invoke(name, input)) as Promise<T>;
  return { kernel, listOps, call };
}

async function phaseTaskOnly(
  graphHarness: ReturnType<typeof createMemoryGraph>,
  tick: { value: number },
): Promise<void> {
  const env = await boot(graphHarness, false, tick);
  try {
    const names = await env.listOps();
    assert.ok(names.includes("task.create") && names.includes("task.schema"));
    assert.equal(
      names.some((n) => n.startsWith("adr.") || n.startsWith("diagram.") || n.startsWith("component.")),
      false,
    );
    const schema = await env.call<{ pluginId: string; entityType: string }>("task.schema", {});
    assert.deepEqual(
      { pluginId: schema.pluginId, entityType: schema.entityType },
      { pluginId: "system.entity.task", entityType: "task" },
    );
    await env.call("task.create", {
      causeId: "fixture-cause",
      requestId: "t-c1",
      id: "tsk-1",
      title: "Ship plugin split",
      priority: "high",
    });
    await env.call("task.update", { requestId: "t-u1", id: "tsk-1", patch: { status: "in_progress" } });
    const list = await env.call<ListView<TaskEntity>>("task.list", { status: "in_progress" });
    assert.equal(list.total, 1);
    assert.equal(list.items[0]?.version, 2);
  } finally {
    await env.kernel.stop();
  }
}

async function assertTaskIdCollision(call: Awaited<ReturnType<typeof boot>>["call"]): Promise<void> {
  await assert.rejects(
    () =>
      call("task.create", {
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
    assert.ok(names.includes("task.get") && names.includes("adr.create") && names.includes("adr.relation.link"));
    await env.call("adr.create", {
      requestId: "a-c1",
      id: "adr-1",
      title: "Independent entity plugins",
      status: "accepted",
      context: "Monolith blocked toggling",
      decision: "Split into four entity plugins",
      consequences: "Unique decision note",
    });
    await assertTaskIdCollision(env.call);
    await env.call("adr.relation.link", { requestId: "l-1", relationType: "decides", fromId: "adr-1", toId: "tsk-1" });
    const adrView = await env.call<EntityView<AdrEntity>>("adr.get", { id: "adr-1" });
    const taskView = await env.call<EntityView<TaskEntity>>("task.get", { id: "tsk-1" });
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
    const names = await env.listOps();
    assert.equal(
      names.some((n) => n.startsWith("adr.")),
      false,
    );
    const taskView = await env.call<EntityView<TaskEntity>>("task.get", { id: "tsk-1" });
    assert.equal(taskView.entity.status, "in_progress");
    assert.deepEqual(
      taskView.incoming.map((e) => e.id),
      ["decides:adr-1:tsk-1"],
    );
    const rels = await env.call<ListView<EdgeView>>("task.relation.list", { entityId: "tsk-1", direction: "in" });
    assert.equal(rels.total, 1);
    const summary = await env.call<{ total: number; activeRelationsByType: Record<string, number> }>(
      "task.summary",
      {},
    );
    assert.equal(summary.total, 1);
    assert.equal(summary.activeRelationsByType["decides"], 1);
    const leaked = await env.call<ListView<TaskEntity>>("task.search", { query: "Unique decision note" });
    assert.equal(leaked.total, 0);
    await env.call("task.update", { requestId: "t-u2", id: "tsk-1", patch: { status: "in_review" } });
    const after = await env.call<EntityView<TaskEntity>>("task.get", { id: "tsk-1" });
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
    const adrView = await env.call<EntityView<AdrEntity>>("adr.get", { id: "adr-1" });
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
