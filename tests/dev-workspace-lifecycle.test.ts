import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { operations, type Operations } from "../packages/contracts/operations/src/index.ts";
import { DEV_WORKSPACE_PRESET, createDevWorkspace } from "../plugins/preset/dev-workspace/src/index.ts";
import { createEntityAdr } from "../plugins/entity/adr/src/index.ts";
import { createEntityComponent } from "../plugins/entity/component/src/index.ts";
import { createEntityDiagram } from "../plugins/entity/diagram/src/index.ts";
import { createEntityService, entityService } from "../plugins/entity/service/src/index.ts";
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
  const providers = [
    ...DEV_WORKSPACE_PRESET.providerBindings,
    { token: entityService, prefix: "service", owner: "service" },
  ];
  const kernel = createKernel({
    plugins: [
      graphHarness.plugin,
      createEntityTask({ resolveScope }),
      createEntityService({ resolveScope }),
      createEntityAdr({ resolveScope }),
      createEntityDiagram({ resolveScope }),
      createEntityComponent({ resolveScope }),
      createDevWorkspace({ resolveScope }),
      createOperations({ host, providers }),
    ],
    grants: {
      "memory-graph": { read: [], provide: ["graph"] },
      ...DEV_WORKSPACE_PRESET.grants,
      "system.entity.service": { read: ["graph"], provide: [entityService.name] },
      operations: {
        read: providers.map(({ token }) => token.name),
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

void it("does not seed if the caller has dev.write but lacks the owner's write permission", async () => {
  const { kernel, host, call, graphHarness } = await setup();
  try {
    host.set("alice", "graph-a", ["dev.write", "service.read"]);
    await assert.rejects(call("dev.seed", { requestId: "forbidden" }), /Operation failed/);
    assert.equal(graphHarness.applyCount(), 0);
  } finally {
    await kernel.stop();
  }
});

void it("seeds components and ADR links using the component owner's canonical identity", async () => {
  const { kernel, call } = await setup();
  try {
    await call("dev.seed", { requestId: "seed-components" });
    const components = await call<{ items: { id: string; name: string }[] }>("component.list", {});
    const microkernel = components.items.find((item) => item.name === "Microkernel");
    assert.ok(microkernel && microkernel.id.startsWith("component-"));
    const adr = await call<{ outgoing: { id: string }[] }>("adr.get", { id: "adr-0001" });
    assert.ok(adr.outgoing.some(({ id }) => id === `decides:adr-0001:${microkernel.id}`));
  } finally {
    await kernel.stop();
  }
});
