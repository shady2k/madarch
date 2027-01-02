import { z } from "zod";
import { graphOperationsClient, graphTypesResult } from "../packages/contracts/graph/src/operations.ts";
import { runCli } from "../plugins/interface/cli/src/index.ts";
import { invokeTool } from "../plugins/interface/mcp/src/tools.ts";
import { typesOperation } from "../plugins/data/graph-operations/src/types.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import {
  defineOperation,
  operationRegistry,
  operations,
  type TypedOperation,
} from "../packages/contracts/operations/src/index.ts";
import type { OperationProvider, OperationSpec, Operations } from "../packages/contracts/operations/src/index.ts";
import type { Graph, Query, Scope } from "../packages/contracts/graph/src/index.ts";
import { readSnapshot } from "../packages/entity-runtime/src/index.ts";
import { snapshotOf } from "../packages/graph-query/src/snapshot.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import type { Plugin, ServiceToken } from "../packages/plugin-api/src/index.ts";

type Binding = { readonly token: ServiceToken<OperationProvider>; readonly owner: string; readonly prefix: string };
type FixtureOperation = TypedOperation<Record<string, never>, "ok">;
const fixtureOperation = (name: string): FixtureOperation => defineOperation(name, (raw) => z.literal("ok").parse(raw));
const clientOps = {
  taskSchema: fixtureOperation("task.schema"),
  taskSearch: fixtureOperation("task.search"),
  taskList: fixtureOperation("task.list"),
  taskGet: fixtureOperation("task.get"),
  taskRelations: fixtureOperation("task.relation.list"),
  taskCreate: fixtureOperation("task.create"),
  taskUpsert: fixtureOperation("task.upsert"),
  taskUpdate: fixtureOperation("task.update"),
  taskDelete: fixtureOperation("task.delete"),
  taskLink: fixtureOperation("task.relation.link"),
  taskUnlink: fixtureOperation("task.relation.unlink"),
  adrList: fixtureOperation("adr.list"),
  adrCreate: fixtureOperation("adr.create"),
  softwareList: fixtureOperation("software-system.list"),
  softwareCreate: fixtureOperation("software-system.create"),
  repositoryList: fixtureOperation("repository.list"),
  repositoryCreate: fixtureOperation("repository.create"),
  templateDescribe: fixtureOperation("template.describe"),
  mismatchList: fixtureOperation("mismatch.list"),
  sharedList: fixtureOperation("shared.list"),
  sharedOther: fixtureOperation("shared.other"),
};
const noop: OperationSpec["handler"] = () => Promise.resolve("ok");
const schema = { type: "object", additionalProperties: false } as const;
const DEFAULT_PERMS = [
  "task.read",
  "task.write",
  "adr.read",
  "adr.write",
  "software-system.read",
  "software-system.write",
  "repository.read",
  "repository.write",
  "mismatch.read",
  "template.read",
  "graph.read",
];
function makeHost(p = DEFAULT_PERMS, subjects: Record<string, readonly string[]> = { cli: p }) {
  const signal = new AbortController().signal;
  const base = { principal: { id: "alice" }, workspaceId: "ws-a", revision: "1", permissions: p, opaque: {}, signal };
  return { host: { current: () => base, subscribe: () => () => {}, permissionsFor: (id: string) => subjects[id] } };
}
function op(
  name: string,
  mode: "read" | "write",
  permission: string,
  handler = noop,
  entityKind?: string,
): OperationSpec {
  return {
    name,
    description: name,
    locales: { en: { title: `Operation ${name}` }, ru: { title: `Операция ${name}` } },
    permission,
    ...(entityKind ? { entityKind } : {}),
    inputSchema: schema,
    optionalInput: true,
    mode,
    handler,
  };
}
function providerPlugin(t: ServiceToken<OperationProvider>, o: string, p: string, s: OperationSpec[]): Plugin {
  return {
    manifest: { version: "0.1.0", id: o, requires: [], provides: [t] },
    setup: (ctx) => void ctx.provide(t, { owner: o, prefix: p, operations: s }),
  };
}
const taskToken: ServiceToken<OperationProvider> = { name: "task.ops", version: "1.0.0" };
const adrToken: ServiceToken<OperationProvider> = { name: "adr.ops", version: "1.0.0" };
const softwareSystemToken: ServiceToken<OperationProvider> = { name: "software-system.ops", version: "1.0.0" };
const repositoryToken: ServiceToken<OperationProvider> = { name: "repository.ops", version: "1.0.0" };
const mismatchToken: ServiceToken<OperationProvider> = { name: "mismatch.ops", version: "1.0.0" };
const templateToken: ServiceToken<OperationProvider> = { name: "template.ops", version: "1.0.0" };
const graphToken: ServiceToken<OperationProvider> = { name: "graph.ops", version: "1.0.0" };
const typeOf = (n: string) => n.slice(0, n.indexOf("."));
const nested =
  (operation: FixtureOperation): OperationSpec["handler"] =>
  (_i, c) => {
    const invoke = c.invoke?.bind(c);
    return invoke ? operation.call({ invoke }, {}) : Promise.reject(new Error("missing invoke"));
  };
const entityKindOf = (n: string) => {
  const type = typeOf(n);
  return type === "graph" || type === "template" ? undefined : `test.${type}`;
};
const read = (n: string, sub?: FixtureOperation) =>
  op(n, "read", `${typeOf(n)}.read`, sub ? nested(sub) : noop, entityKindOf(n));
const write = (n: string) => op(n, "write", `${typeOf(n)}.write`, noop, entityKindOf(n));
const BINDINGS: Binding[] = [
  { token: taskToken, owner: "task-owner", prefix: "task" },
  { token: adrToken, owner: "adr-owner", prefix: "adr" },
  { token: softwareSystemToken, owner: "software-system-owner", prefix: "software-system" },
  { token: repositoryToken, owner: "repository-owner", prefix: "repository" },
  { token: mismatchToken, owner: "mismatch-owner", prefix: "mismatch" },
  { token: templateToken, owner: "template-owner", prefix: "template" },
  { token: graphToken, owner: "graph-owner", prefix: "graph" },
];
const taskMetadata = {
  keyEdge: { target: "task", relationType: "parent", optional: true, requiredForFill: true },
  relations: {
    in: ["reference"],
    out: ["reference"],
    required: { reference: { target: ["task", "adr"], count: 2 } },
    endpoints: {
      reference: [
        ["task", "adr"],
        ["task", "adr"],
      ],
    },
  },
  directedRelations: {
    outgoing: [
      { from: "task", relation: "reference", to: "task" },
      { from: "task", relation: "reference", to: "adr" },
    ],
    inverse: [
      { from: "task", relation: "reference", to: "task" },
      { from: "adr", relation: "reference", to: "task" },
    ],
  },
  dag: {
    root: false,
    dependencies: [
      { relationType: "reference", role: "reference", targets: ["task", "adr"], requiredForFillOnly: false },
    ],
  },
} as const;
function taskReads() {
  return [
    read(clientOps.taskList.name),
    read(clientOps.taskGet.name, clientOps.taskList),
    read(clientOps.taskRelations.name, clientOps.adrList),
    { ...read(clientOps.taskSearch.name), internalToWorkspace: true as const },
  ];
}
const describeType = (type: string) => ({
  ...op(`${type}.schema`, "read", `${type}.read`, () => Promise.reject(new Error("Schema RPC called")), `test.${type}`),
  entityType: type,
  internalToWorkspace: true as const,
  entitySchema: () => ({
    title: `Example ${type}`,
    idPrefix: "WK",
    fields: ["title"],
    ...(type === "task" ? taskMetadata : {}),
  }),
});
function providerPlugins(): Plugin[] {
  const task = taskReads();
  task.push(
    ...[
      clientOps.taskCreate,
      clientOps.taskUpsert,
      clientOps.taskUpdate,
      clientOps.taskDelete,
      clientOps.taskLink,
      clientOps.taskUnlink,
    ].map(({ name }) => write(name)),
  );
  const graph = [...["schema", "search", "show", "text"].map((x) => read(`graph.${x}`)), typesOperation];
  task.push(describeType("task"));
  return [
    providerPlugin(taskToken, "task-owner", "task", task),
    providerPlugin(adrToken, "adr-owner", "adr", [
      read(clientOps.adrList.name),
      write(clientOps.adrCreate.name),
      describeType("adr"),
    ]),
    providerPlugin(softwareSystemToken, "software-system-owner", "software-system", [
      read(clientOps.softwareList.name),
      write(clientOps.softwareCreate.name),
    ]),
    providerPlugin(repositoryToken, "repository-owner", "repository", [
      read(clientOps.repositoryList.name),
      write(clientOps.repositoryCreate.name),
    ]),
    providerPlugin(mismatchToken, "mismatch-owner", "mismatch", [
      op(clientOps.mismatchList.name, "read", "mismatch.read", noop, "other.kind"),
    ]),
    providerPlugin(templateToken, "template-owner", "template", [read(clientOps.templateDescribe.name)]),
    providerPlugin(graphToken, "graph-owner", "graph", graph),
  ];
}
function makeKernel(host: ReturnType<typeof makeHost>["host"], strict = false) {
  const grants: Record<string, { read?: Plugin["manifest"]["provides"]; provide?: Plugin["manifest"]["provides"] }> = {
    operations: { read: BINDINGS.map((b) => b.token), provide: [operations] },
  };
  for (const b of BINDINGS) grants[b.owner] = { provide: [b.token] };
  const validator = createContractValidator({ mode: strict ? "strict" : "boundary" });
  return createKernel({
    plugins: [...providerPlugins(), createOperations({ host, providers: BINDINGS, validator })],
    grants,
    interceptServiceCall: validator.interceptServiceCall,
  });
}
type ClientGrant = Parameters<NonNullable<Operations["forClient"]>>[0];
const grant = (over: ClientGrant = {}): ClientGrant => ({
  principalId: "cli",
  grantId: "grant-1",
  workspaceId: "ws-a",
  revision: "1",
  actions: ["read"],
  types: ["test.task"],
  live: () => true,
  ...over,
});
function clientFor(ops: Operations, g: ClientGrant): Operations {
  const c = ops.forClient?.(g);
  if (!c) throw new Error("missing forClient");
  return c;
}
// Exercise runtime validation of inputs rejected by the static contract.
function malformedClient(
  ops: Operations,
  input:
    | undefined
    | (Omit<ClientGrant, "live"> & {
        live?: boolean | (() => boolean);
        unexpected?: () => boolean;
      }),
): Operations {
  const forClient = ops.forClient?.bind(ops);
  assert.ok(forClient);
  return forClient(input as ClientGrant);
}
void test("web sessions do not publish or invoke generated type schemas", async () => {
  const kernel = makeKernel(makeHost().host);
  await kernel.start();
  try {
    await kernel.use(operations, async (ops) => {
      const web = ops.forWeb?.();
      assert.ok(web);
      assert.equal(web.describe(clientOps.taskSchema.name), undefined);
      assert.ok(!web.list().includes(clientOps.taskSchema.name));
      await assert.rejects(clientOps.taskSchema.call(web, {}), /Operation not found/);
    });
  } finally {
    await kernel.stop();
  }
});
void test("client grant actions and types restrict visibility and invocation", async () => {
  const kernel = makeKernel(makeHost().host);
  await kernel.start();
  await kernel.use(operations, async (ops) => {
    const read = clientFor(ops, grant());
    assert.deepEqual([...read.list()].sort(), [
      "graph.schema",
      "graph.search",
      "graph.show",
      "graph.text",
      "graph.types",
      "task.get",
      "task.list",
      "task.relation.list",
    ]);
    assert.equal(read.describe(clientOps.taskCreate.name), undefined);
    assert.equal(read.describe(clientOps.taskSearch.name), undefined);
    await assert.rejects(clientOps.taskSearch.call(read, {}), /Operation not found/);
    assert.equal(read.describe(clientOps.adrList.name), undefined);
    assert.equal(read.describe(clientOps.softwareList.name), undefined);
    assert.equal(read.describe(clientOps.repositoryList.name), undefined);
    assert.equal(await clientOps.taskList.call(read, {}), "ok");
    assert.equal(await clientOps.taskGet.call(read, {}), "ok");
    await assert.rejects(clientOps.taskRelations.call(read, {}), /Operation failed/);
    await assert.rejects(clientOps.taskCreate.call(read, {}), /Operation not found/);
    await assert.rejects(clientOps.adrList.call(read, {}), /Operation not found/);
    const both = clientFor(ops, grant({ types: ["test.task", "test.adr"] }));
    assert.equal(await clientOps.taskRelations.call(both, {}), "ok");
    const create = clientFor(ops, grant({ actions: ["read", "create"] }));
    const names = create.list();
    for (const operation of [clientOps.taskCreate, clientOps.taskLink]) assert.ok(names.includes(operation.name));
    for (const operation of [clientOps.taskUpsert, clientOps.taskUpdate, clientOps.taskDelete, clientOps.taskUnlink])
      assert.ok(!names.includes(operation.name));
    assert.equal(await clientOps.taskCreate.call(create, {}), "ok");
    await assert.rejects(clientOps.taskUpsert.call(create, {}), /Operation not found/);
    await assert.rejects(clientOps.taskDelete.call(create, {}), /Operation not found/);
  });
  await kernel.stop();
});
void test("client grant allows registered entity operations without exposing non-entity operations", async () => {
  const kernel = makeKernel(makeHost().host);
  await kernel.start();
  await kernel.use(operations, async (ops) => {
    const entity = clientFor(
      ops,
      grant({ types: ["test.software-system", "test.repository"], actions: ["read", "create"] }),
    );
    assert.ok(entity.list().includes(clientOps.softwareList.name));
    assert.ok(entity.list().includes(clientOps.softwareCreate.name));
    assert.ok(entity.list().includes(clientOps.repositoryList.name));
    assert.ok(entity.list().includes(clientOps.repositoryCreate.name));
    assert.ok(!entity.list().includes(clientOps.templateDescribe.name));
    assert.equal(await clientOps.softwareCreate.call(entity, {}), "ok");
    assert.equal(await clientOps.repositoryCreate.call(entity, {}), "ok");
    const legacy = clientFor(ops, grant({ types: ["software-system", "repository"], actions: ["read"] }));
    assert.ok(legacy.list().includes(clientOps.softwareList.name));
    assert.ok(legacy.list().includes(clientOps.repositoryList.name));
    const wildcard = clientFor(ops, grant({ types: ["*"], actions: ["read"] }));
    assert.ok(wildcard.list().includes(clientOps.softwareList.name));
    assert.ok(wildcard.list().includes(clientOps.repositoryList.name));
    assert.ok(!wildcard.list().includes(clientOps.templateDescribe.name));
  });
  await kernel.stop();
});
void test("already-issued short client types keep their original scope without widening", async () => {
  const kernel = makeKernel(makeHost().host);
  await kernel.start();
  await kernel.use(operations, async (ops) => {
    const legacy = clientFor(
      ops,
      grant({ types: ["task", "adr", "software-system", "repository", "template", "mismatch"], actions: ["read"] }),
    );
    assert.deepEqual([...legacy.list()].sort(), [
      "adr.list",
      "graph.schema",
      "graph.search",
      "graph.show",
      "graph.text",
      "graph.types",
      "repository.list",
      "software-system.list",
      "task.get",
      "task.list",
      "task.relation.list",
    ]);
    for (const operation of [clientOps.taskList, clientOps.adrList, clientOps.softwareList, clientOps.repositoryList])
      assert.equal(await operation.call(legacy, {}), "ok");
    assert.equal(await clientOps.taskRelations.call(legacy, {}), "ok");
    for (const operation of [clientOps.templateDescribe, clientOps.mismatchList])
      await assert.rejects(operation.call(legacy, {}), /Operation not found/);
  });
  await kernel.stop();
});
void test("ambiguous legacy short client type is denied for both canonical kinds", async () => {
  const host = makeHost([...DEFAULT_PERMS, "shared.read"]).host;
  const kernel = createKernel({
    plugins: [
      createOperations({ host, allowRegistration: true, validator: createContractValidator({ mode: "boundary" }) }),
    ],
    grants: { operations: { read: [], provide: [operations, operationRegistry] } },
  });
  await kernel.start();
  await kernel.use(operationRegistry, (registry) => {
    const binding = { owner: "shared-owner", prefix: "shared" };
    registry.register(
      { ...binding, operations: [op(clientOps.sharedList.name, "read", "shared.read", noop, "alpha.shared")] },
      binding,
    );
    registry.register(
      { ...binding, operations: [op(clientOps.sharedOther.name, "read", "shared.read", noop, "beta.shared")] },
      binding,
    );
  });
  await kernel.use(operations, async (ops) => {
    const denied = clientFor(ops, grant({ types: ["shared"], actions: ["read"] }));
    assert.deepEqual([...denied.list()], []);
    await assert.rejects(clientOps.sharedList.call(denied, {}), /Operation not found/);
    await assert.rejects(clientOps.sharedOther.call(denied, {}), /Operation not found/);
    const alpha = clientFor(ops, grant({ types: ["alpha.shared"], actions: ["read"] }));
    assert.deepEqual([...alpha.list()], ["shared.list"]);
    assert.equal(alpha.describe(clientOps.sharedOther.name), undefined);
    await assert.rejects(clientOps.sharedOther.call(alpha, {}), /Operation not found/);
  });
  await kernel.stop();
});
void test("client grant requires operation prefix to match registered entity kind", async () => {
  const kernel = makeKernel(makeHost().host);
  await kernel.start();
  await kernel.use(operations, async (ops) => {
    for (const types of [["mismatch"], ["other.kind"], ["*"]]) {
      const c = clientFor(ops, grant({ types }));
      assert.ok(!c.list().includes(clientOps.mismatchList.name), `mismatch exposed for types ${types.join(",")}`);
      assert.equal(c.describe(clientOps.mismatchList.name), undefined);
      await assert.rejects(clientOps.mismatchList.call(c, {}), /Operation not found/);
    }
  });
  await kernel.stop();
});

void test("client grant write actions map to upsert, update, delete, and types", async () => {
  const kernel = makeKernel(makeHost().host);
  await kernel.start();
  await kernel.use(operations, async (ops) => {
    const up = clientFor(ops, grant({ actions: ["read", "create", "update"], types: ["test.task", "test.adr"] }));
    for (const operation of [clientOps.taskUpsert, clientOps.taskUpdate, clientOps.adrCreate])
      assert.ok(up.list().includes(operation.name));
    assert.equal(await clientOps.taskUpsert.call(up, {}), "ok");
    assert.equal(await clientOps.adrCreate.call(up, {}), "ok");
    await assert.rejects(clientOps.taskDelete.call(up, {}), /Operation not found/);
    const all = clientFor(ops, grant({ actions: ["read", "create", "update", "delete"], types: ["*"] }));
    assert.equal(await clientOps.taskDelete.call(all, {}), "ok");
    assert.equal(await clientOps.taskUnlink.call(all, {}), "ok");
    assert.equal(await clientOps.adrCreate.call(all, {}), "ok");
  });
  await kernel.stop();
});
void test("client grants fail closed and use subject permissions, not host", async () => {
  const kernel = makeKernel(makeHost(DEFAULT_PERMS, { cli: ["adr.read"] }).host);
  await kernel.start();
  await kernel.use(operations, async (ops) => {
    const c = clientFor(ops, grant({ types: ["test.task", "test.adr"] }));
    assert.deepEqual([...c.list()], ["adr.list"]);
    assert.equal(await clientOps.adrList.call(c, {}), "ok");
    await assert.rejects(clientOps.taskList.call(c, {}), /Operation not found/);
    const bad = [undefined, grant({ live: () => false }), grant({ actions: [] }), grant({ types: [] })];
    const more = [grant({ actions: ["write"] }), grant({ grantId: "" })];
    const rest = [grant({ workspaceId: "ws-b" }), grant({ revision: "2" })];
    for (const g of [...bad, ...more, ...rest]) {
      const b = g === undefined ? malformedClient(ops, g) : clientFor(ops, g);
      assert.deepEqual(b.list(), []);
      assert.equal(b.describe(clientOps.taskList.name), undefined);
      await assert.rejects(clientOps.taskList.call(b, {}), /Operation not found/);
    }
  });
  await kernel.stop();
  const unknown = makeKernel(makeHost(DEFAULT_PERMS, {}).host);
  await unknown.start();
  await unknown.use(operations, async (ops) => {
    const c = clientFor(ops, grant());
    assert.deepEqual(c.list(), []);
    await assert.rejects(clientOps.taskList.call(c, {}), /Operation not found/);
  });
  await unknown.stop();
});
void test("readSnapshot resolves edge endpoints in one batch and hides forbidden types", async () => {
  const calls: Query[] = [];
  const node = (id: string, entityType: string) => ({ kind: "node", value: { id, entityType, title: id } });
  const edge = (id: string, fromId: string, toId: string) => ({
    kind: "edge",
    value: { id, fromId, toId, relationType: "links", active: true },
  });
  const rows = [
    node("task-1", "task"),
    node("task-2", "task"),
    node("adr-1", "adr"),
    edge("e-task", "task-1", "task-2"),
    edge("e-cross", "task-1", "adr-1"),
  ];
  const graph: Graph = {
    apply() {
      throw new Error("readSnapshot must not write");
    },
    read: (_scope, q) => {
      calls.push(q);
      if (q.ids) return Promise.resolve({ items: rows.filter((r) => q.ids?.includes(`node:${r.value.id}`)) });
      if (q.edgeEndpointId) return Promise.resolve({ items: rows.filter((r) => r.kind === "edge") });
      return Promise.resolve({ items: rows });
    },
  };
  const scope: Scope = { graphId: "fixture", subject: "alice", revision: "1" };
  const sig = new AbortController().signal;
  const edgeSnap = await readSnapshot(graph, scope, sig, 1, { edgeEndpointId: "task-1" }, ["task"]);
  assert.deepEqual([...edgeSnap.edges.keys()], ["e-task"]);
  assert.equal(calls.filter((q) => q.ids).length, 1);
  const full = await readSnapshot(graph, scope, sig, 1, 10, ["task"]);
  assert.deepEqual([...full.nodes.keys()], ["task-1", "task-2"]);
  assert.deepEqual([...full.nodeIds], ["task-1", "task-2"]);
  assert.deepEqual([...full.edges.keys()], ["e-task"]);
  assert.deepEqual([...snapshotOf(rows, ["task"]).nodes.keys()], ["task-1", "task-2"]);
  assert.deepEqual([...snapshotOf(rows, ["task"]).edges.keys()], ["e-task"]);
  assert.equal(snapshotOf(rows, ["*"]).nodes.size, 3);
  assert.equal(snapshotOf(rows, []).nodes.size, 0);
});

void test("strict accepts only the live callback in client grants and keeps checking revocation", async () => {
  const kernel = makeKernel(makeHost().host, true);
  const controller = new AbortController();
  try {
    await kernel.start();
    await kernel.use(operations, async (ops) => {
      const live = () => !controller.signal.aborted;
      const client = clientFor(ops, grant({ live }));
      assert.equal(await clientOps.taskList.call(client, {}), "ok");
      const expired = clientFor(ops, grant({ live: () => false }));
      await assert.rejects(clientOps.taskList.call(expired, {}), /Operation not found/);
      assert.throws(() => malformedClient(ops, { ...grant(), unexpected: () => true }), /JSON data/);
      assert.throws(() => malformedClient(ops, { ...grant(), live: true }), /live/);
      controller.abort();
      await assert.rejects(clientOps.taskList.call(client, {}), /Operation not found/);
    });
  } finally {
    await kernel.stop();
  }
});

void test("typed graph types preserves the grounded write example for an authorized agent", async () => {
  const signal = new AbortController().signal;
  const principal = { id: "agent" };
  const context: Parameters<OperationSpec["handler"]>[1] = {
    principal,
    workspaceId: "workspace",
    revision: "1",
    opaque: null,
    signal,
    audit: {
      actor: { ...principal, kind: "agent", name: "Fixture" },
      via: "cli",
      effectivePrincipal: { ...principal, revision: "1", scope: { permissions: ["graph.read"] } },
    },
    visibleEntitySchemas: () =>
      new Map([
        ["requirement", { grounding: { blocks: [{ field: "statement", kind: "field" }] } }],
        ["statement", {}],
        ["quote", {}],
      ]),
    canPlanEntityWrite: () => true,
    describeEntityWrites: (type) =>
      ({
        create: {
          operation: `${type}.create`,
          inputSchema:
            type === "requirement"
              ? {
                  type: "object" as const,
                  additionalProperties: false as const,
                  required: ["statement"],
                  properties: { statement: { type: "string" } },
                }
              : {
                  type: "object" as const,
                  additionalProperties: false as const,
                  properties: {},
                },
          parse: () => ({}),
        },
        "relation.link": {
          operation: `${type}.relation.link`,
          inputSchema: {
            type: "object" as const,
            additionalProperties: false as const,
            properties: {},
          },
          parse: () => ({}),
        },
      }),
  };
  const typed = graphOperationsClient({ invoke: (_name, input) => typesOperation.handler(input, context) });
  const input = { type: "requirement" };
  await assert.rejects(typed.types({ type: "" }), /type/);
  const raw = await typesOperation.handler(input, context);
  assert.match(JSON.stringify(raw), /requirement-example/);
  assert.deepEqual(await typed.types(input), raw);
});

function assertScopedCompactDetail(
  detail: Extract<ReturnType<typeof graphTypesResult.parse>, { fields: readonly { name: string }[] }>,
) {
  assert.doesNotMatch(JSON.stringify(detail), /"adr"/);
  assert.deepEqual(detail.relations, [
    { relation: "reference", direction: "in", targetTypes: ["task"] },
    { relation: "reference", direction: "out", targetTypes: ["task"] },
  ]);
  assert.deepEqual(detail.prerequisites, [
    { relation: "parent", targetTypes: ["task"], minCount: 1, requiredWhen: "fill" },
    { relation: "reference", targetTypes: ["task"], minCount: 2, requiredWhen: "always" },
  ]);
}

void test("types discovers enabled empty kinds and shares compact details across CLI and MCP", async () => {
  const kernel = makeKernel(makeHost().host);
  await kernel.start();
  try {
    await kernel.use(operations, async (ops) => {
      const client = clientFor(ops, grant());
      const cli = (args: string[]) => runCli(args, { operations: client });
      assert.deepEqual((await cli(["ls", "--json"])).output, {
        ok: true,
        data: { types: [{ type: "task", title: "Example task" }] },
      });
      assert.deepEqual((await cli(["types", "--query", "WK", "--json"])).output, {
        ok: true,
        data: {
          types: [{ type: "task", title: "Example task" }],
          next: "madarch types task --json",
        },
      });
      const result = await cli(["types", "task", "--json"]);
      assert.equal(result.exitCode, 0);
      const detail = graphTypesResult.parse((result.output as { ok: true; data: unknown }).data);
      assert.ok("fields" in detail);
      const typed = graphOperationsClient(client);
      assert.deepEqual(await typed.types({ type: "task" }), detail);
      assert.deepEqual(await invokeTool(client, "madarch_types", { type: "task" }, AbortSignal.timeout(1000)), detail);
      assertScopedCompactDetail(detail);
      const web = ops.forWeb?.();
      assert.ok(web);
      const full = await graphOperationsClient(web).types({ type: "task" });
      assert.ok("schema" in full);
      assert.ok(full.relations.some(({ targetTypes }) => targetTypes?.includes("adr")));
      assert.equal(Object.hasOwn(full, "fields"), false);
      const denied = await typed.types({ type: "adr" });
      assert.deepEqual(denied, await typed.types({ type: "nonexistent" }));
      assert.deepEqual(await typed.types({ query: "adr" }), { types: [], next: "madarch types <type> --json" });
      const empty = clientFor(ops, grant({ types: ["test.repository"] }));
      assert.deepEqual(await graphOperationsClient(empty).types(), { types: [] });
    });
  } finally {
    await kernel.stop();
  }
});
