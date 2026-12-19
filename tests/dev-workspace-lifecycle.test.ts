import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { operations, type Operations } from "../packages/contracts/operations/src/index.ts";
import { DEV_WORKSPACE_PRESET, createDevWorkspace, devWorkspace } from "../plugins/preset/dev-workspace/src/index.ts";
import { createEntityAdr, entityAdr } from "../plugins/entity/adr/src/index.ts";
import { createEntityComponent, entityComponent } from "../plugins/entity/component/src/index.ts";
import { createEntityDiagram, entityDiagram } from "../plugins/entity/diagram/src/index.ts";
import { createEntityTask, entityTask } from "../plugins/entity/task/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createMemoryGraph, createTestHost } from "./dev-workspace-graph.ts";

interface WriteResult {
  readonly outcome: "rolled_back" | "committed" | "unknown";
  readonly value?: unknown;
}

const resolveScope = (ctx: { workspaceId: string; principal: { id: string }; revision: string }) => ({
  graphId: ctx.workspaceId,
  subject: ctx.principal.id,
  revision: ctx.revision,
});

async function setup() {
  const graphHarness = createMemoryGraph();
  const host = createTestHost("alice", "graph-a", DEV_WORKSPACE_PRESET.permissions);
  const kernel = createKernel({
    plugins: [
      graphHarness.plugin,
      createEntityTask({ resolveScope }),
      createEntityAdr({ resolveScope }),
      createEntityDiagram({ resolveScope }),
      createEntityComponent({ resolveScope }),
      createDevWorkspace({ resolveScope }),
      createOperations({ host, providers: DEV_WORKSPACE_PRESET.providerBindings }),
    ],
    grants: {
      "memory-graph": { read: [], provide: ["graph.v1"] },
      ...DEV_WORKSPACE_PRESET.grants,
      operations: {
        read: [entityTask.name, entityAdr.name, entityDiagram.name, entityComponent.name, devWorkspace.name],
        provide: [operations.name],
      },
    },
  });
  await kernel.start();
  const call = <T>(name: string, input: unknown) =>
    kernel.use(operations, (ops: Operations) => ops.invoke(name, input)) as Promise<T>;
  return { kernel, graphHarness, host, call };
}

async function checkOutcomes(env: Awaited<ReturnType<typeof setup>>): Promise<void> {
  env.graphHarness.setNextOutcome("rolled_back");
  const rolled = await env.call<WriteResult>("task.create", { requestId: "w-rb", id: "t-rb", title: "Rolled back" });
  assert.deepEqual(rolled, { outcome: "rolled_back" });
  env.graphHarness.setNextOutcome("unknown");
  assert.deepEqual(await env.call<WriteResult>("dev.seed", { requestId: "seed-unk" }), { outcome: "unknown" });
  env.graphHarness.setApplyHook(() => {
    env.host.revokeAll();
  });
  const revoked = await env.call<WriteResult>("task.create", {
    requestId: "w-rev",
    id: "t-rev",
    title: "Committed before revoke",
  });
  assert.deepEqual(revoked, { outcome: "committed" });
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
    await call("task.create", { requestId: "c1", id: "t-dup", title: "Original" });
    await assert.rejects(
      () => call("task.create", { requestId: "c2", id: "t-dup", title: "Duplicate" }),
      /Operation failed/,
    );
    await assert.rejects(
      () => call("task.update", { requestId: "u1", id: "t-dup", patch: { entityType: "adr" } }),
      /Operation failed/,
    );
    const kept = await call<{ entity: { title: string; version: number } }>("task.get", { id: "t-dup" });
    assert.deepEqual({ title: kept.entity.title, version: kept.entity.version }, { title: "Original", version: 1 });
    const provider = await kernel.use(entityTask, (p) => p);
    const getSpec = provider.operations.find((op) => op.name === "task.get");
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
