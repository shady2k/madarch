import { graphRow } from "../packages/contracts/graph/src/index.ts";
import { z } from "zod";
import { defineEntityTestOperation } from "../test-support/entity-test-operations.ts";
import { entityRegressionCalls, entityRegressionOps } from "../test-support/entity-regression-operations.ts";
import { describe, it } from "node:test";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import assert from "node:assert/strict";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { operations } from "../packages/contracts/operations/src/index.ts";
import { DEV_WORKSPACE_PRESET, createDevWorkspace } from "../plugins/preset/dev-workspace/src/index.ts";
import { createEntityAdr, decidesRelation } from "../plugins/entity/adr/src/index.ts";
import { createEntityComponent, dependsOnRelation } from "../plugins/entity/component/src/index.ts";
import { createEntityDiagram, describesRelation } from "../plugins/entity/diagram/src/index.ts";
import { createEntityRequirement } from "../plugins/entity/requirement/src/index.ts";
import { createEntityService } from "../plugins/entity/service/src/index.ts";
import { blocksRelation, createEntityTask, entityTask, implementsRelation } from "../plugins/entity/task/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createMemoryGraph, createTestHost } from "./dev-workspace-graph.ts";

const writeTask = defineEntityTestOperation(
  "task.create",
  graphRow.and(
    z.object({
      outcome: z.enum(["rolled_back", "committed", "unknown"]),
    }),
  ),
);
const seedWorkspace = defineEntityTestOperation("dev.seed", graphRow.and(z.object({ outcome: z.string() })));
const readTask = entityRegressionOps.detail("task.get");

const resolveScope = (ctx: { workspaceId: string; principal: { id: string }; revision: string }) => ({
  graphId: ctx.workspaceId,
  subject: ctx.principal.id,
  revision: ctx.revision,
});

async function setup() {
  const graphHarness = createMemoryGraph("graph-a");
  const host = createTestHost("alice", "graph-a", DEV_WORKSPACE_PRESET.permissions);
  const providers = DEV_WORKSPACE_PRESET.providerBindings;
  const kernel = createKernel({
    plugins: [
      graphHarness.plugin,
      createEntityTask({ resolveScope }),
      createEntityRequirement({ resolveScope }),
      createEntityService({ resolveScope }),
      createEntityAdr({ resolveScope }),
      createEntityDiagram({ resolveScope }),
      createEntityComponent({ resolveScope }),
      createDevWorkspace({
        resolveScope,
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
  const call = entityRegressionCalls(kernel);
  return { kernel, graphHarness, host, call };
}

async function checkOutcomes(env: Awaited<ReturnType<typeof setup>>): Promise<void> {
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
}

async function assertTaskReadStopped(kernel: Awaited<ReturnType<typeof setup>>["kernel"]) {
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
}

void describe("entity plugins and preset outcomes and guards", () => {
  void it("preserves rolled_back and unknown outcomes and strips value on revoke", async () => {
    const env = await setup();
    try {
      await checkOutcomes(env);
    } finally {
      await env.kernel.stop();
    }
  });

  void it("rejects duplicate ids, unknown fields, and stops cleanly", async () => {
    const { kernel, call } = await setup();
    await call(writeTask, { causeId: "fixture-cause", requestId: "c1", id: "t-dup", title: "Original" });
    await assert.rejects(
      () => call(writeTask, { causeId: "fixture-cause", requestId: "c2", id: "t-dup", title: "Duplicate" }),
      /Operation failed/,
    );
    await assert.rejects(
      () =>
        call(entityRegressionOps.discard("task.update"), {
          requestId: "u1",
          id: "t-dup",
          patch: { entityType: "adr" },
        }),
      /Invalid input/,
    );
    const kept = await call(readTask, { id: "t-dup" });
    assert.deepEqual({ title: kept.entity.title, version: kept.entity.version }, { title: "Original", version: 1 });
    await assertTaskReadStopped(kernel);
  });
});

void it("does not seed if the caller has dev.write but lacks the owner's write permission", async () => {
  const { kernel, host, call, graphHarness } = await setup();
  try {
    host.set("alice", "graph-a", ["dev.write", "service.read"]);
    await assert.rejects(call(seedWorkspace, { requestId: "forbidden" }), /Operation failed/);
    assert.equal(graphHarness.applyCount(), 0);
  } finally {
    await kernel.stop();
  }
});

void it("seeds components and ADR links using the component owner's canonical identity", async () => {
  const { kernel, call } = await setup();
  try {
    await call(seedWorkspace, { requestId: "seed-components" });
    const components = await call(entityRegressionOps.list("component.list"), {});
    const microkernel = components.items.find((item) => item.name === "Microkernel");
    assert.ok(microkernel && microkernel.id.startsWith("component-"));
    const adr = await call(entityRegressionOps.detail("adr.get"), { id: "adr-0001" });
    assert.ok(adr.outgoing.some(({ id }) => id === `decides:adr-0001:${microkernel.id}`));
  } finally {
    await kernel.stop();
  }
});
