import { type GraphValue } from "../packages/contracts/graph/src/index.ts";
import { entityRegressionCalls, entityRegressionOps } from "../test-support/entity-regression-operations.ts";
import { entityExtensions } from "../packages/entity-runtime/src/index.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { graph } from "../packages/contracts/graph/src/index.ts";
import { operations } from "../packages/contracts/operations/src/index.ts";
import { validateSchema, type EntitySchema } from "../packages/entity-runtime/src/schema.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createEntityAdr, entityAdr } from "../plugins/entity/adr/src/index.ts";
import { createEntityComponent, entityComponent } from "../plugins/entity/component/src/index.ts";
import { createEntityFile, entityFile } from "../plugins/entity/file/src/index.ts";
import { createEntityRepository, entityRepository } from "../plugins/entity/repository/src/index.ts";
import { createEntityService, entityService } from "../plugins/entity/service/src/index.ts";
import { createEntityTask, entityTask } from "../plugins/entity/task/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createMemoryGraph, createTestHost } from "./dev-workspace-graph.ts";

const resolveScope = (ctx: { workspaceId: string; principal: { id: string }; revision: string }) => ({
  graphId: ctx.workspaceId,
  subject: ctx.principal.id,
  revision: ctx.revision,
});

const PERMS = ["task", "adr", "component", "service", "repository", "file"].flatMap((p) => [`${p}.read`, `${p}.write`]);

type Grant = { read: Plugin["manifest"]["provides"]; provide: Plugin["manifest"]["provides"] };

async function boot(taskPaging?: { maxPages?: number; pageSize?: number }) {
  const graphHarness = createMemoryGraph("graph-rel-reg");
  const host = createTestHost("alice", "graph-rel-reg", PERMS);
  const plugins = [
    ["task", entityTask, () => createEntityTask({ resolveScope, ...taskPaging })],
    ["adr", entityAdr, () => createEntityAdr({ resolveScope })],
    ["component", entityComponent, () => createEntityComponent({ resolveScope })],
    ["service", entityService, () => createEntityService({ resolveScope })],
    ["repository", entityRepository, () => createEntityRepository({ resolveScope })],
    ["file", entityFile, () => createEntityFile({ resolveScope })],
  ] as const;
  const entityPlugins = plugins.map(([, , make]) => make());
  const grantEntries: Array<readonly [string, Grant]> = [
    ["memory-graph", { read: [], provide: [graph] }],
    ...entityPlugins.map(({ manifest }) => [manifest.id, { read: [graph], provide: manifest.provides }] as const),
    ["operations", { read: plugins.map(([, token]) => token), provide: [operations] }],
  ];
  const kernel = createKernel({
    plugins: [
      graphHarness.plugin,
      ...entityPlugins,
      createOperations({
        validator: createContractValidator(),
        host,
        providers: plugins.map(([p, token]) => ({ token, owner: p, prefix: p })),
      }),
    ],
    grants: Object.fromEntries(grantEntries),
    inspectExtensions: ({ name }) => (name.startsWith("entity.") ? entityExtensions : undefined),
  });
  await kernel.start();
  const call = entityRegressionCalls(kernel);
  return { kernel, call };
}

function baseSchema(endpoints: GraphValue): EntitySchema {
  const schema: EntitySchema = {
    prefix: "widget",
    catalogId: "acme.widget",
    kind: "acme.widget",
    title: "Widget",
    menu: "Widgets",
    titleField: "name",
    key: ["name"],
    fields: { name: { type: "text" } },
    relations: { out: ["x.y"], in: [] },
  };
  Reflect.set(schema.relations, "endpoints", endpoints);
  return schema;
}

async function assertMixedList(): Promise<void> {
  const env = await boot();
  try {
    const repo = (
      await env.call(entityRegressionOps.writeEntity("repository.create"), { requestId: "r1", name: "repo" })
    ).value?.entity.id;
    await env.call(entityRegressionOps.writeEntity("file.create"), { requestId: "r2", path: "a.ts", ownerId: repo });
    const svc = (await env.call(entityRegressionOps.writeEntity("service.create"), { requestId: "r3", name: "core" }))
      .value?.entity.id;
    const comp = (
      await env.call(entityRegressionOps.writeEntity("component.create"), {
        requestId: "r4",
        title: "Comp",
        name: "comp",
        componentKind: "plugin",
        ownerId: svc,
      })
    ).value?.entity.id;
    await env.call(entityRegressionOps.writeEntity("task.create"), {
      causeId: "fixture-cause",
      requestId: "r5",
      id: "tsk-1",
      title: "Task",
    });
    await env.call(entityRegressionOps.discard("task.relation.link"), {
      requestId: "r6",
      relationType: "implements",
      fromId: "tsk-1",
      toId: comp,
    });
    const listed = await env.call(entityRegressionOps.list("task.relation.list"), {});
    assert.deepEqual(
      listed.items.map((e) => e.relationType),
      ["implements", "implements"],
    );
    assert.equal(listed.total, 2);
  } finally {
    await env.kernel.stop();
  }
}

async function assertTaskCauseGuard(): Promise<void> {
  const env = await boot();
  try {
    const task = { requestId: "cause-guard", id: "guarded-task", title: "Guarded task" };
    await assert.rejects(() => env.call(entityRegressionOps.discard("task.create"), task), /Invalid input/);
    await assert.rejects(
      () => env.call(entityRegressionOps.discard("task.create"), { ...task, causeId: "missing" }),
      /Operation failed/,
    );
    assert.equal(await env.call(entityRegressionOps.missing("task.get"), { id: task.id }), null);
    await env.call(entityRegressionOps.discard("task.create"), { ...task, causeId: "fixture-cause" });
    const created = await env.call(entityRegressionOps.detail("task.get"), { id: task.id });
    assert.ok(created.outgoing.some((edge) => edge.relationType === "implements" && edge.toId === "fixture-cause"));
  } finally {
    await env.kernel.stop();
  }
}

async function assertPaging(): Promise<void> {
  const env = await boot({ pageSize: 1, maxPages: 2 });
  const envWide = await boot({ pageSize: 1, maxPages: 10 });
  try {
    for (const id of ["t1", "t2", "t3"]) {
      await env.call(entityRegressionOps.discard("task.create"), {
        causeId: "fixture-cause",
        requestId: `a-${id}`,
        identifier: id,
        id,
        title: id,
      });
      await envWide.call(entityRegressionOps.discard("task.create"), {
        causeId: "fixture-cause",
        requestId: `b-${id}`,
        identifier: id,
        id,
        title: id,
      });
    }
    await assert.rejects(() => env.call(entityRegressionOps.discard("task.relation.list"), {}), /Operation failed/);
    assert.equal((await envWide.call(entityRegressionOps.list("task.relation.list"), {})).total, 3);
  } finally {
    await env.kernel.stop();
    await envWide.kernel.stop();
  }
}

async function assertRequestId(): Promise<void> {
  const env = await boot();
  try {
    await env.call(entityRegressionOps.discard("adr.create"), {
      requestId: "a1",
      id: "adr-1",
      title: "A",
      context: "C",
      decision: "D",
    });
    await env.call(entityRegressionOps.discard("task.create"), {
      causeId: "fixture-cause",
      requestId: "t1",
      id: "tsk-1",
      title: "T",
    });
    await env.call(entityRegressionOps.discard("adr.relation.link"), {
      requestId: "l1",
      relationType: "decides",
      fromId: "adr-1",
      toId: "tsk-1",
      note: "same",
    });
    for (const bad of [{}, { requestId: "   " }]) {
      await assert.rejects(
        () =>
          env.call(entityRegressionOps.discard("adr.relation.link"), {
            ...bad,
            relationType: "decides",
            fromId: "adr-1",
            toId: "tsk-1",
            note: "same",
          }),
        /Invalid input/,
      );
    }
  } finally {
    await env.kernel.stop();
  }
}

function assertEndpoints(): void {
  for (const bad of [
    [],
    null,
    "bad",
    { "x.y": [["a"], ["b"], ["c"]] },
    { "x.y": [["a"]] },
    { "x.y": "bad" },
    { "x.y": [[], ["b"]] },
    { "x.y": [["a"], [""]] },
  ]) {
    assert.throws(() => validateSchema(baseSchema(bad)));
  }
  assert.doesNotThrow(() => validateSchema(baseSchema({ "x.y": [["a"], ["b"]] })));
}

function assertRequiredTargets(): void {
  const withRequired = (target: string | readonly string[]): EntitySchema => {
    const base = baseSchema({ "x.y": [["widget"], ["a", "b"]] });
    return {
      ...base,
      relations: { ...base.relations, required: { "x.y": { target, count: 1 } } },
    };
  };
  for (const bad of ["", "   ", [], ["a", "a"], ["a", ""]]) {
    assert.throws(() => validateSchema(withRequired(bad)));
  }
  assert.doesNotThrow(() => validateSchema(withRequired("a")));
  assert.doesNotThrow(() => validateSchema(withRequired(["a", "b"])));
}

void it("rejects sparse relation name lists and endpoint kinds", () => {
  const sparse = new Array<string>(1);
  const base = baseSchema({ "x.y": [["a"], ["b"]] });
  assert.throws(() => validateSchema({ ...base, relations: { ...base.relations, out: sparse } }), /Invalid relations/);
  assert.throws(() => validateSchema(baseSchema({ "x.y": [sparse, ["b"]] })), /Invalid endpoint: x.y/);
});

void describe("ALX-4810 review regressions", () => {
  void it("requires an existing cause and commits the task and link together", assertTaskCauseGuard);
  void it("filters relation.list({}) by declared types on a mixed graph", assertMixedList);
  void it("forwards plugin maxPages and pageSize to relation.list", assertPaging);
  void it("rejects repeated link without valid requestId before unchanged branch", assertRequestId);
  void it("rejects malformed endpoints declarations in validateSchema", assertEndpoints);
  void it("validates single and multiple required relation targets", assertRequiredTargets);
});
