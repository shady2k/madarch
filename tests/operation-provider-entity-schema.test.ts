import assert from "node:assert/strict";
import { test } from "node:test";
import type { OperationProvider, OperationSpec } from "../packages/contracts/operations/src/index.ts";
import { operationWriteTransaction, operations, type Operations } from "../packages/contracts/operations/src/index.ts";
import { graph } from "../packages/contracts/graph/src/index.ts";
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
            atomic: async (_scope: unknown, _signal: unknown, work: () => Promise<void>) => {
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

async function bootWithTaskAndComponent() {
  const graphHarness = createMemoryGraph();
  const host = createTestHost("alice", "ws-entity-schema", PERMISSIONS);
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

void test("registers task and component in graph.types and exposes task in graph.write", async () => {
  const kernel = await bootWithTaskAndComponent();
  try {
    const typesResult = (await kernel.use(operations, (ops: Operations) => ops.invoke("graph.types", {}))) as {
      types: { type: string }[];
    };
    const typeNames = typesResult.types.map((item) => item.type);
    assert.ok(typeNames.includes("task"), `Expected task in graph.types, got: ${typeNames.join(", ")}`);
    assert.ok(typeNames.includes("component"), `Expected component in graph.types, got: ${typeNames.join(", ")}`);

    const writeResult = (await kernel.use(operations, (ops: Operations) =>
      ops.invoke("graph.write", {
        key: "check-task-write",
        writes: [{ type: "task", action: "create", input: { title: "Demo" } }],
      }),
    )) as { outcome: string; problems?: { code: string }[] };
    assert.ok(
      !(writeResult.problems ?? []).some((problem) => problem.code === "write_unavailable"),
      `Expected task.create to be available in graph.write, got: ${JSON.stringify(writeResult)}`,
    );
  } finally {
    await kernel.stop();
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
  } as unknown as OperationProvider;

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
