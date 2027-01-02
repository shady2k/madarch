import { describe, it } from "node:test";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import assert from "node:assert/strict";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { operations, type Operations } from "../packages/contracts/operations/src/index.ts";
import { TRACKER_PRESET, createTracker } from "../plugins/preset/tracker/src/index.ts";
import { createEntityProduct } from "../plugins/entity/product/src/index.ts";
import { createEntityMilestone } from "../plugins/entity/milestone/src/index.ts";
import { createEntityDefect } from "../plugins/entity/defect/src/index.ts";
import { createEntityPerson } from "../plugins/entity/person/src/index.ts";
import { blocksRelation, createEntityTask } from "../plugins/entity/task/src/index.ts";
import type { TaskEntity } from "../plugins/entity/task/src/spec.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { entityExtensions } from "../packages/entity-runtime/src/index.ts";
import { createMemoryGraph, createTestHost } from "./dev-workspace-graph.ts";

interface WriteResult<T> {
  readonly outcome: "rolled_back" | "committed" | "unknown";
  readonly value?: T;
}

interface EntityView<T> {
  readonly entity: T;
  readonly outgoing: readonly { readonly id: string; readonly active: boolean; readonly version: number }[];
}

type Caller = <T>(name: string, input: object) => Promise<T>;

const resolveScope = (ctx: { workspaceId: string; principal: { id: string }; revision: string }) => ({
  graphId: ctx.workspaceId,
  subject: ctx.principal.id,
  revision: ctx.revision,
});

const seedRelations = {
  milestone_product: "milestone-product",
  affects: "affects",
  blocks: blocksRelation,
  owns: "owns",
  executes: "executes",
};

async function setup(permissions: readonly string[] = TRACKER_PRESET.permissions, pageSize = 2) {
  const graphHarness = createMemoryGraph("graph-a");
  const providers = TRACKER_PRESET.providerBindings;
  const host = createTestHost("alice", "graph-a", permissions);
  let tick = 0;
  const now = () => `2026-12-19T19:00:${String(tick++).padStart(2, "0")}.000Z`;
  const entityPlugins = [
    createEntityProduct({ resolveScope, now }),
    createEntityMilestone({ resolveScope, now }),
    createEntityTask({ resolveScope, pageSize, now }),
    createEntityDefect({ resolveScope, now }),
    createEntityPerson({ resolveScope, now }),
  ];
  const entityGrants = Object.fromEntries(
    entityPlugins.map((plugin) => [
      plugin.manifest.id,
      { read: plugin.manifest.requires, provide: plugin.manifest.provides },
    ]),
  );
  const kernel = createKernel({
    inspectExtensions: ({ name }) => (name.startsWith("entity.") ? entityExtensions : undefined),
    plugins: [
      graphHarness.plugin,
      ...entityPlugins,
      createTracker({ resolveScope, pageSize, relations: seedRelations }),
      createOperations({ host, providers, validator: createContractValidator() }),
    ],
    grants: {
      "memory-graph": { read: [], provide: [{ name: "graph", version: "1.0.0" }] },
      ...TRACKER_PRESET.grants,
      ...entityGrants,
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

void describe("tracker preset with product, milestone, task, defect, and person plugins", () => {
  void it("exposes only preset and seed on tracker and seeds idempotently", async () => {
    const { kernel, call, listOps } = await setup();
    try {
      const ops = await listOps();
      assert.equal(
        ops.some((name) => name.startsWith("tracker.entity.") || name.startsWith("tracker.relation.")),
        false,
      );
      const preset = await call<typeof TRACKER_PRESET>("tracker.preset", {});
      assert.equal(preset.id, "tracker");
      assert.deepEqual(
        preset.plugins.map((p) => p.id),
        [
          "system.entity.product",
          "system.entity.milestone",
          "system.entity.task",
          "system.entity.defect",
          "system.entity.person",
        ],
      );
      const first = await call<WriteResult<{ createdNodes: number; createdEdges: number }>>("tracker.seed", {
        requestId: "seed-1",
      });
      assert.equal(first.outcome, "committed");
      assert.equal(first.value?.createdNodes, 7);
      assert.equal(first.value?.createdEdges, 5);
      await call("task.update", { requestId: "edit-1", id: "tsk-wire-tracker", patch: { status: "done" } });
      const second = await call<WriteResult<{ createdNodes: number; createdEdges: number }>>("tracker.seed", {
        requestId: "seed-2",
      });
      assert.equal(second.outcome, "committed");
      assert.equal(second.value?.createdNodes, 0);
      assert.equal(second.value?.createdEdges, 0);
      const edited = await call<EntityView<TaskEntity>>("task.get", { id: "tsk-wire-tracker" });
      assert.equal(edited.entity.status, "done");
    } finally {
      await kernel.stop();
    }
  });
});
