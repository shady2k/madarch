import { compileEntityModel } from "../apps/madarch/src/entities.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { graph, type Graph } from "../packages/contracts/graph/src/index.ts";
import {
  operationWriteTransaction,
  operations,
  type OperationProvider,
  type OperationSpec,
} from "../packages/contracts/operations/src/index.ts";
import { entityExtensions } from "../packages/entity-runtime/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createGraphOperations, graphOperations } from "../plugins/data/graph-operations/src/index.ts";
import { createEntityComponent, entityComponent } from "../plugins/entity/component/src/index.ts";
import { COMPONENT_TYPE_RULE } from "../plugins/entity/component/src/spec.ts";
import { createEntityTask, entityTask } from "../plugins/entity/task/src/index.ts";
import { TASK_TYPE_RULE } from "../plugins/entity/task/src/spec.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { buildTable, registryApi, type OperationTable } from "../plugins/platform/operations/src/registry.ts";
import { defineEntityTestOperation } from "../test-support/entity-test-operations.ts";
import { createMemoryGraph, createTestHost } from "./dev-workspace-graph.ts";

const emptySchema = { type: "object", additionalProperties: false, properties: {} } as const;
const compileNoop = () => () => {};
const noopSpec = (name: string, extra?: Partial<OperationSpec>): OperationSpec => ({
  name,
  description: `Run ${name}`,
  locales: { en: { title: "Run operation" }, ru: { title: "Запуск операции" } },
  permission: "widget.read",
  inputSchema: emptySchema,
  mode: "read",
  handler: () => Promise.resolve({ ok: true }),
  ...extra,
});

const graphTypesOp = defineEntityTestOperation(
  "graph.types",
  z.object({ types: z.array(z.object({ type: z.string() })) }),
);
const graphWriteOp = defineEntityTestOperation(
  "graph.write",
  z.object({
    outcome: z.string(),
    written: z.boolean(),
    problems: z.array(z.object({ code: z.string() })).default([]),
  }),
);
const taskListOp = defineEntityTestOperation(
  "task.list",
  z.object({ items: z.array(z.object({ id: z.string(), entityType: z.string(), title: z.string() })) }),
);
const taskGetOp = defineEntityTestOperation(
  "task.get",
  z.object({
    entity: z.object({ id: z.string(), entityType: z.string(), title: z.string() }),
    outgoing: z.array(z.object({ relationType: z.string(), toId: z.string() })),
  }),
);

const resolveScope = (ctx: { workspaceId: string; principal: { id: string }; revision: string }) => ({
  graphId: ctx.workspaceId,
  subject: ctx.principal.id,
  revision: ctx.revision,
});

const PERMISSIONS = ["graph.read", "graph.write", "task.read", "task.write", "component.read", "component.write"];

function makeGrants() {
  return {
    "memory-graph": { read: [], provide: [{ name: "graph", version: "1.0.0" }] },
    "system.entity.task": {
      read: [{ name: "graph", version: "1.0.0" }],
      provide: [{ ...entityTask, extensions: [{ slot: "entity", id: TASK_TYPE_RULE.kind }] }],
    },
    "system.entity.component": {
      read: [{ name: "graph", version: "1.0.0" }],
      provide: [{ ...entityComponent, extensions: [{ slot: "entity", id: COMPONENT_TYPE_RULE.kind }] }],
    },
    "graph-operations": {
      read: [{ name: "graph", version: "1.0.0" }],
      provide: [graphOperations, operationWriteTransaction],
    },
    operations: { read: [entityTask, entityComponent, graphOperations], provide: [operations] },
  };
}

type AtomicArgs = Parameters<NonNullable<Graph["atomic"]>>;

function withAtomicGraph(plugin: ReturnType<typeof createMemoryGraph>["plugin"]) {
  return {
    ...plugin,
    setup(ctx: Parameters<typeof plugin.setup>[0]) {
      return plugin.setup({
        ...ctx,
        provide(token, value) {
          if (token.name !== graph.name || !value || typeof value !== "object") return ctx.provide(token, value);
          const wrapped = {
            ...value,
            atomic: async (_scope: AtomicArgs[0], _signal: AtomicArgs[1], work: AtomicArgs[2]) => {
              await work();
              return { outcome: "committed" as const };
            },
          };
          return ctx.provide(token, wrapped as typeof value);
        },
      });
    },
  };
}

async function bootWithTaskAndComponent(permissions: readonly string[] = PERMISSIONS) {
  const graphHarness = createMemoryGraph();
  const host = createTestHost("alice", "ws-entity-schema", permissions);
  const plugins = [
    withAtomicGraph(graphHarness.plugin),
    createEntityTask({ resolveScope }),
    createEntityComponent({ resolveScope }),
    createGraphOperations({ resolveScope, onAccessChange: () => () => {}, atomicWrites: true }),
    createOperations({
      validator: createContractValidator(),
      host,
      providers: [
        { token: entityTask, owner: "task", prefix: "task" },
        { token: entityComponent, owner: "component", prefix: "component" },
        { token: graphOperations, owner: "graph-operations", prefix: "graph" },
      ],
    }),
  ];
  const kernel = createKernel({
    plugins,
    grants: makeGrants(),
    inspectExtensions: ({ name }) => (name.startsWith("entity.") ? entityExtensions : undefined),
  });
  await kernel.start();
  return kernel;
}

async function verifyCreatedTask(kernel: Awaited<ReturnType<typeof bootWithTaskAndComponent>>) {
  const list = await kernel.use(operations, (ops) => taskListOp.call(ops, {}));
  const created = list.items.find((item) => item.title === "Demo");
  assert.ok(created, `Expected created task in task.list, got: ${JSON.stringify(list)}`);
  const detail = await kernel.use(operations, (ops) => taskGetOp.call(ops, { id: created.id }));
  assert.equal(detail.entity.entityType, "task");
  assert.equal(detail.entity.title, "Demo");
  assert.ok(
    detail.outgoing.some((edge) => edge.relationType === "implements" && edge.toId === "req-1"),
    `Expected implements edge to req-1, got: ${JSON.stringify(detail.outgoing)}`,
  );
}

void test("registers task and component in graph.types and exposes task in graph.write", async () => {
  const kernel = await bootWithTaskAndComponent();
  try {
    const typesResult = await kernel.use(operations, (ops) => graphTypesOp.call(ops, {}));
    const typeNames = typesResult.types.map((item) => item.type);
    assert.ok(typeNames.includes("task"), `Expected task in graph.types, got: ${typeNames.join(", ")}`);
    assert.ok(typeNames.includes("component"), `Expected component in graph.types, got: ${typeNames.join(", ")}`);

    await kernel.use(graph, (backend) =>
      backend.apply(
        { graphId: "ws-entity-schema", subject: "alice", revision: "1" },
        "seed-req-1",
        [{ kind: "node", value: { id: "req-1", entityType: "requirement", title: "Seed requirement", version: 1 } }],
        new AbortController().signal,
      ),
    );

    const writeResult = await kernel.use(operations, (ops) =>
      graphWriteOp.call(ops, {
        key: "check-task-write",
        writes: [{ type: "task", action: "create", input: { title: "Demo", causeId: "req-1" } }],
      }),
    );
    assert.equal(writeResult.outcome, "committed", JSON.stringify(writeResult));
    assert.equal(writeResult.written, true, JSON.stringify(writeResult));
    assert.equal(writeResult.problems.length, 0, JSON.stringify(writeResult));
    await verifyCreatedTask(kernel);
  } finally {
    await kernel.stop();
  }
});

void test("compiled task definition reaches schema and discovery; ACL filters the projection", async () => {
  const model = compileEntityModel();
  const definition = model.definitions.find(({ prefix }) => prefix === "task");
  assert.equal(definition, TASK_TYPE_RULE);
  assert.ok(model.prefixes.includes("task"));
  assert.ok(model.entityReferencePolicy({ entityType: "task" }).registeredTarget("task"));
  for (const allowed of [true, false]) {
    const kernel = await bootWithTaskAndComponent(allowed ? ["graph.read", "task.read"] : ["graph.read"]);
    try {
      await kernel.use(operations, async (ops) => {
        const { types } = await graphTypesOp.call(ops, {});
        assert.equal(
          types.some(({ type }) => type === "task"),
          allowed,
        );
        if (allowed) {
          const schema = await ops.invoke("task.schema", {});
          assert.deepEqual(z.object({ grounding: z.unknown(), relations: z.unknown() }).parse(schema), {
            grounding: definition.grounding,
            relations: definition.relations,
          });
        } else {
          await assert.rejects(() => ops.invoke("task.schema", {}));
        }
      });
    } finally {
      await kernel.stop();
    }
  }
});

void test("throws immediately when a provider declares entityType without entitySchema", () => {
  const table: OperationTable = new Map();
  const api = registryApi(table, () => {}, compileNoop);
  const badProvider = {
    owner: "widget",
    prefix: "widget",
    entityType: "widget",
    operations: [noopSpec("widget.schema")],
  };

  assert.throws(
    () =>
      Reflect.apply((p: OperationProvider, b: { owner: string; prefix: string }) => api.register(p, b), api, [
        badProvider,
        { owner: "widget", prefix: "widget" },
      ]),
    /without entitySchema/,
  );
  assert.equal(table.size, 0);
});

void test("throws immediately when a provider with entitySchema has no indexed schema operation for its entityType", () => {
  const table: OperationTable = new Map();
  const api = registryApi(table, () => {}, compileNoop);
  const badProvider: OperationProvider = {
    owner: "widget",
    prefix: "widget",
    entityType: "widget",
    entitySchema: () => ({ title: "Widget" }),
    operations: [noopSpec("widget.list", { entityType: "widget" })],
  };

  assert.throws(() => api.register(badProvider, { owner: "widget", prefix: "widget" }), /without entitySchema/);
  assert.equal(table.size, 0);
});

void test("throws immediately when a provider has an operation with another entityType lacking entitySchema", () => {
  const table: OperationTable = new Map();
  const api = registryApi(table, () => {}, compileNoop);
  const badProvider: OperationProvider = {
    owner: "widget",
    prefix: "widget",
    entityType: "widget",
    entitySchema: () => ({ title: "Widget" }),
    operations: [
      noopSpec("widget.schema", { entityType: "widget", entitySchema: () => ({ title: "Widget" }) }),
      noopSpec("widget.other", { entityType: "other" }),
    ],
  };

  assert.throws(() => api.register(badProvider, { owner: "widget", prefix: "widget" }), /without entitySchema/);
  assert.equal(table.size, 0);
});

void test("throws immediately when an operation declares entityType without any entitySchema", () => {
  const badProvider: OperationProvider = {
    owner: "gadget",
    prefix: "gadget",
    operations: [noopSpec("gadget.list", { entityType: "gadget" })],
  };
  const token = { name: "entity.gadget", version: "1.0.0" };

  assert.throws(
    () => buildTable([{ token, owner: "gadget", prefix: "gadget" }], () => badProvider, compileNoop),
    /without entitySchema/,
  );
});
