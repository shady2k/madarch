import { graphRow } from "../packages/contracts/graph/src/index.ts";
import { z } from "zod";
import { defineEntityTestOperation } from "../test-support/entity-test-operations.ts";
import { entityRegressionCalls, entityRegressionOps } from "../test-support/entity-regression-operations.ts";
import { describe, it } from "node:test";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import assert from "node:assert/strict";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { operations } from "../packages/contracts/operations/src/index.ts";
import { TRACKER_PRESET, createTracker } from "../plugins/preset/tracker/src/index.ts";
import { createEntityProduct } from "../plugins/entity/product/src/index.ts";
import { createEntityMilestone } from "../plugins/entity/milestone/src/index.ts";
import { createEntityDefect } from "../plugins/entity/defect/src/index.ts";
import { createEntityPerson } from "../plugins/entity/person/src/index.ts";
import { blocksRelation, createEntityTask, entityTask } from "../plugins/entity/task/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { entityExtensions } from "../packages/entity-runtime/src/index.ts";
import { createMemoryGraph, createTestHost } from "./dev-workspace-graph.ts";

const writeTask = defineEntityTestOperation(
  "task.create",
  graphRow.and(
    z.object({
      outcome: z.enum(["rolled_back", "committed", "unknown"]),
    }),
  ),
);
const seedWorkspace = defineEntityTestOperation("tracker.seed", graphRow.and(z.object({ outcome: z.string() })));
const readTask = entityRegressionOps.detail("task.get");

const resolveScope = (ctx: { workspaceId: string; principal: { id: string }; revision: string }) => ({
  graphId: ctx.workspaceId,
  subject: ctx.principal.id,
  revision: ctx.revision,
});

async function setup() {
  const graphHarness = createMemoryGraph("graph-a");
  const host = createTestHost("alice", "graph-a", TRACKER_PRESET.permissions);
  const providers = TRACKER_PRESET.providerBindings;
  const entityPlugins = [
    createEntityProduct({ resolveScope }),
    createEntityMilestone({ resolveScope }),
    createEntityTask({ resolveScope }),
    createEntityDefect({ resolveScope }),
    createEntityPerson({ resolveScope }),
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
      createTracker({
        resolveScope,
        relations: {
          milestone_product: "milestone-product",
          affects: "affects",
          blocks: blocksRelation,
          owns: "owns",
          executes: "executes",
        },
      }),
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
  const call = entityRegressionCalls(kernel);
  return { kernel, graphHarness, host, call };
}

void describe("tracker preset outcomes and guards", () => {
  void it("preserves rolled_back and unknown outcomes and strips value on revoke", async () => {
    const env = await setup();
    try {
      env.graphHarness.setNextOutcome("rolled_back");
      const rolled = await env.call(writeTask, {
        causeId: "fixture-cause",
        requestId: "w-rb",
        id: "t-rb",
        title: "Rolled back",
      });
      assert.deepEqual(rolled, { outcome: "rolled_back" });
      env.graphHarness.setNextOutcome("unknown");
      assert.deepEqual(await env.call(seedWorkspace, { requestId: "seed-unk" }), { outcome: "unknown" });
      env.graphHarness.setApplyHook(() => {
        env.host.revokeAll();
      });
      const revoked = await env.call(writeTask, {
        causeId: "fixture-cause",
        requestId: "w-rev",
        id: "t-rev",
        title: "Committed before revoke",
      });
      assert.deepEqual(revoked, { outcome: "committed" });
    } finally {
      await env.kernel.stop();
    }
  });

  void it("does not seed if the caller has tracker.write but lacks entity write permission", async () => {
    const { kernel, host, call, graphHarness } = await setup();
    try {
      host.set("alice", "graph-a", ["tracker.write", "product.read"]);
      await assert.rejects(call(seedWorkspace, { requestId: "forbidden" }), /Operation failed/);
      assert.equal(graphHarness.applyCount(), 0);
    } finally {
      await kernel.stop();
    }
  });

  void it("rejects duplicate ids and stops cleanly", async () => {
    const { kernel, call } = await setup();
    await call(writeTask, { causeId: "fixture-cause", requestId: "c1", id: "t-dup", title: "Original" });
    await assert.rejects(
      () => call(writeTask, { causeId: "fixture-cause", requestId: "c2", id: "t-dup", title: "Duplicate" }),
      /Operation failed/,
    );
    const kept = await call(readTask, { id: "t-dup" });
    assert.deepEqual({ title: kept.entity.title, version: kept.entity.version }, { title: "Original", version: 1 });
    const provider = await kernel.use(entityTask, (p) => p);
    const getSpec = provider.operations.find((op) => op.name === readTask.name);
    assert.ok(getSpec);
    await kernel.stop();
    const ctx = {
      principal: { id: "alice" },
      workspaceId: "graph-a",
      revision: "r1",
      opaque: undefined,
      signal: new AbortController().signal,
    };
    await assert.rejects(() => getSpec.handler({ id: "t-dup" }, ctx), /stopped/);
  });
});
