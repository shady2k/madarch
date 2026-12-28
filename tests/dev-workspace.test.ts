import { describe, it } from "node:test";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import assert from "node:assert/strict";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { operations, type Operations } from "../packages/contracts/operations/src/index.ts";
import { DEV_WORKSPACE_PRESET, createDevWorkspace } from "../plugins/preset/dev-workspace/src/index.ts";
import { createEntityAdr, decidesRelation } from "../plugins/entity/adr/src/index.ts";
import { createEntityComponent, dependsOnRelation } from "../plugins/entity/component/src/index.ts";
import { createEntityDiagram, describesRelation } from "../plugins/entity/diagram/src/index.ts";
import { createEntityRequirement } from "../plugins/entity/requirement/src/index.ts";
import { createEntityService } from "../plugins/entity/service/src/index.ts";
import { blocksRelation, createEntityTask, implementsRelation } from "../plugins/entity/task/src/index.ts";
import type { TaskEntity } from "../plugins/entity/task/src/spec.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createMemoryGraph, createTestHost } from "./dev-workspace-graph.ts";

interface WriteResult<T> {
  readonly outcome: "rolled_back" | "committed" | "unknown";
  readonly value?: T;
}

interface EdgeView {
  readonly id: string;
  readonly active: boolean;
  readonly version: number;
}

interface EntityView<T> {
  readonly entity: T;
  readonly outgoing: readonly EdgeView[];
}

interface ListView<T> {
  readonly items: readonly T[];
  readonly total: number;
}

type Caller = <T>(name: string, input: unknown) => Promise<T>;

const resolveScope = (ctx: { workspaceId: string; principal: { id: string }; revision: string }) => ({
  graphId: ctx.workspaceId,
  subject: ctx.principal.id,
  revision: ctx.revision,
});

async function setup(permissions: readonly string[] = DEV_WORKSPACE_PRESET.permissions, pageSize = 2) {
  const graphHarness = createMemoryGraph("graph-a");
  const providers = DEV_WORKSPACE_PRESET.providerBindings;
  const host = createTestHost("alice", "graph-a", [...permissions, "service.write"]);
  let tick = 0;
  const now = () => `2026-12-19T19:00:${String(tick++).padStart(2, "0")}.000Z`;
  const kernel = createKernel({
    plugins: [
      graphHarness.plugin,
      createEntityTask({ resolveScope, pageSize, now }),
      createEntityAdr({ resolveScope, pageSize, now }),
      createEntityDiagram({ resolveScope, pageSize, now }),
      createEntityComponent({ resolveScope, pageSize, now }),
      createEntityRequirement({ resolveScope }),
      createEntityService({ resolveScope, now }),
      createDevWorkspace({
        resolveScope,
        pageSize,
        relations: {
          implements: implementsRelation,
          blocks: blocksRelation,
          decides: decidesRelation,
          describes: describesRelation,
          depends_on: dependsOnRelation,
        },
      }),
      createOperations({ host, providers, validator: createContractValidator() }),
    ],
    grants: {
      "memory-graph": { read: [], provide: [{ name: "graph", version: "1.0.0" }] },
      ...DEV_WORKSPACE_PRESET.grants,
      operations: {
        read: providers.map(({ token }) => token),
        provide: [operations],
      },
    },
  });
  await kernel.start();
  const call: Caller = (name, input) =>
    kernel.use(operations, (ops: Operations) => ops.invoke(name, input)) as Promise<never>;
  const listOps = () => kernel.use(operations, (ops: Operations) => ops.list());
  return { kernel, host, call, listOps };
}

const SAMPLE_CREATES = [
  [
    "task.create",
    {
      requestId: "r-t",
      id: "tsk-1",
      causeId: "fixture-cause",
      title: "Wire preset",
      status: "todo",
      priority: "high",
      assignee: "dev-l1",
      tags: ["kernel-v2"],
    },
  ],
  [
    "adr.create",
    {
      requestId: "r-a",
      id: "adr-1",
      title: "Isolate by graphId",
      status: "accepted",
      context: "Universal platform",
      decision: "Use graphId everywhere",
      consequences: "Reusable core",
    },
  ],
  [
    "diagram.create",
    { requestId: "r-d", id: "dgm-1", title: "Core map", format: "mermaid", content: "flowchart LR\n  A-->B" },
  ],
] as const;

type ComponentFields = { title: string; componentKind: string; contracts?: string[] };
async function createComponentFixture(call: Caller, fields: ComponentFields) {
  const owner = await call<WriteResult<{ entity: { id: string } }>>("service.create", {
    requestId: "svc-fixture",
    name: "Madarch",
  });
  assert.ok(owner.value);
  const component = await call<WriteResult<{ entity: { id: string } }>>("component.create", {
    ...fields,
    requestId: "cmp-fixture",
    ownerId: owner.value.entity.id,
  });
  assert.equal(component.outcome, "committed");
  assert.ok(component.value);
  return component.value.entity.id;
}

async function runCrudCheck(call: Caller): Promise<void> {
  for (const [op, payload] of SAMPLE_CREATES) await call(op, payload);
  await createComponentFixture(call, { title: "Operations", componentKind: "plugin", contracts: ["operations"] });
  const upd = await call<WriteResult<{ entity: TaskEntity }>>("task.update", {
    requestId: "r-u",
    id: "tsk-1",
    patch: { status: "in_review" },
  });
  assert.equal(upd.value?.entity.version, 2);
  const filtered = await call<ListView<TaskEntity>>("task.list", {
    status: "in_review",
    priority: "high",
    assignee: "dev-l1",
    tag: "kernel-v2",
  });
  assert.equal(filtered.total, 1);
  const found = await call<ListView<{ id: string }>>("diagram.search", { query: "flowchart" });
  assert.deepEqual(
    found.items.map((e) => e.id),
    ["dgm-1"],
  );
}

async function runRelationCheck(call: Caller, host: ReturnType<typeof createTestHost>): Promise<void> {
  await call("task.create", { causeId: "fixture-cause", requestId: "e1", id: "t1", title: "Task 1" });
  const componentId = await createComponentFixture(call, { title: "Core", componentKind: "kernel" });
  await call("task.relation.link", { requestId: "l1", relationType: "implements", fromId: "t1", toId: componentId });
  await assert.rejects(
    () => call("task.relation.link", { requestId: "ls", relationType: "blocks", fromId: "t1", toId: "t1" }),
    /Operation failed/,
  );
  await assert.rejects(
    () => call("task.relation.link", { requestId: "lm", relationType: "depends_on", fromId: "t1", toId: "missing" }),
    /Operation failed/,
  );
  const retracted = await call<WriteResult<{ relation: EdgeView }>>("task.relation.unlink", {
    requestId: "u1",
    relationType: "implements",
    fromId: "t1",
    toId: componentId,
  });
  assert.equal(retracted.value?.relation.active, false);
  const inactive = await call<ListView<EdgeView>>("task.relation.list", { entityId: "t1", includeInactive: true });
  assert.equal(inactive.total, 2);
  await call("task.relation.link", { requestId: "l2", relationType: "implements", fromId: "t1", toId: componentId });
  const reactivated = await call<EntityView<TaskEntity>>("task.get", { id: "t1" });
  assert.equal(reactivated.outgoing.find(({ id }) => id === `implements:t1:${componentId}`)?.version, 3);
  host.set("alice", "graph-b", DEV_WORKSPACE_PRESET.permissions);
  assert.equal((await call<ListView<TaskEntity>>("task.list", {})).total, 0);
}

async function runSeedAndPresetCheck(call: Caller, listOps: () => Promise<readonly string[]>): Promise<void> {
  const ops = await listOps();
  assert.equal(
    ops.some((name) => name.startsWith("dev.entity.") || name.startsWith("dev.relation.")),
    false,
  );
  const preset = await call<typeof DEV_WORKSPACE_PRESET>("dev.preset", {});
  assert.deepEqual(
    preset.plugins.map((p) => p.id),
    [
      "system.entity.task",
      "system.entity.adr",
      "system.entity.diagram",
      "system.entity.component",
      "system.entity.service",
    ],
  );
  const first = await call<WriteResult<{ createdNodes: number; createdEdges: number }>>("dev.seed", {
    requestId: "seed-1",
  });
  assert.equal(first.value?.createdNodes, 19);
  assert.equal(first.value.createdEdges, 20);
  await call("task.update", { requestId: "edit-1", id: "tsk-web-stand", patch: { status: "done" } });
  const second = await call<WriteResult<{ createdNodes: number; createdEdges: number }>>("dev.seed", {
    requestId: "seed-2",
  });
  assert.equal(second.value?.createdNodes, 0);
  assert.equal(second.value.createdEdges, 0);
  const edited = await call<EntityView<TaskEntity>>("task.get", { id: "tsk-web-stand" });
  assert.equal(edited.entity.status, "done");
}

void describe("dev-workspace preset with four independent entity plugins", () => {
  void it("supports CRUD, filtering, and search across task, adr, diagram, and component plugins", async () => {
    const { kernel, call } = await setup();
    try {
      await runCrudCheck(call);
    } finally {
      await kernel.stop();
    }
  });

  void it("manages cross-plugin relations, endpoint guards, and graph isolation", async () => {
    const { kernel, host, call } = await setup();
    try {
      await runRelationCheck(call, host);
    } finally {
      await kernel.stop();
    }
  });

  void it("exposes only preset and seed on dev-workspace and seeds kernel-v2 idempotently", async () => {
    const { kernel, call, listOps } = await setup();
    try {
      await runSeedAndPresetCheck(call, listOps);
    } finally {
      await kernel.stop();
    }
  });
});
