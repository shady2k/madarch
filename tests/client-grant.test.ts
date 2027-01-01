import { graphOperationsClient, graphTypesResult } from "../packages/contracts/graph/src/operations.ts";
import { runCli } from "../plugins/interface/cli/src/index.ts";
import { invokeTool } from "../plugins/interface/mcp/src/tools.ts";
import { typesOperation } from "../plugins/data/graph-operations/src/types.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { operationRegistry, operations } from "../packages/contracts/operations/src/index.ts";
import type { OperationProvider, OperationSpec, Operations } from "../packages/contracts/operations/src/index.ts";
import type { Graph, GraphRow, Query } from "../packages/contracts/graph/src/index.ts";
import { readSnapshot } from "../packages/entity-runtime/src/index.ts";
import { snapshotOf } from "../packages/graph-query/src/snapshot.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import type { Plugin, ServiceToken } from "../packages/plugin-api/src/index.ts";

type Binding = { readonly token: ServiceToken<OperationProvider>; readonly owner: string; readonly prefix: string };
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
  (n: string): OperationSpec["handler"] =>
  (_i, c) =>
    c.invoke ? c.invoke(n, {}) : Promise.reject(new Error("missing invoke"));
const entityKindOf = (n: string) => {
  const type = typeOf(n);
  return type === "graph" || type === "template" ? undefined : `test.${type}`;
};
const read = (n: string, sub?: string) => op(n, "read", `${typeOf(n)}.read`, sub ? nested(sub) : noop, entityKindOf(n));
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
    read("task.list"),
    read("task.get", "task.list"),
    read("task.relation.list", "adr.list"),
    { ...read("task.search"), internalToWorkspace: true as const },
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
  const w = (x: string) => write(`task.${x}`);
  const task = taskReads();
  task.push(...["create", "upsert", "update", "delete", "relation.link", "relation.unlink"].map(w));
  const graph = [...["schema", "search", "show", "text"].map((x) => read(`graph.${x}`)), typesOperation];
  task.push(describeType("task"));
  return [
    providerPlugin(taskToken, "task-owner", "task", task),
    providerPlugin(adrToken, "adr-owner", "adr", [read("adr.list"), write("adr.create"), describeType("adr")]),
    providerPlugin(softwareSystemToken, "software-system-owner", "software-system", [
      read("software-system.list"),
      write("software-system.create"),
    ]),
    providerPlugin(repositoryToken, "repository-owner", "repository", [
      read("repository.list"),
      write("repository.create"),
    ]),
    providerPlugin(mismatchToken, "mismatch-owner", "mismatch", [
      op("mismatch.list", "read", "mismatch.read", noop, "other.kind"),
    ]),
    providerPlugin(templateToken, "template-owner", "template", [read("template.describe")]),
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
const grant = (over: Record<string, unknown> = {}) => ({
  principalId: "cli",
  grantId: "grant-1",
  workspaceId: "ws-a",
  revision: "1",
  actions: ["read"],
  types: ["test.task"],
  live: () => true,
  ...over,
});
function clientFor(ops: Operations, g: unknown): Operations {
  const c = ops.forClient?.(g as never);
  if (!c) throw new Error("missing forClient");
  return c;
}
void test("web sessions do not publish or invoke generated type schemas", async () => {
  const kernel = makeKernel(makeHost().host);
  await kernel.start();
  try {
    await kernel.use(operations, async (ops) => {
      const web = ops.forWeb?.();
      assert.ok(web);
      assert.equal(web.describe("task.schema"), undefined);
      assert.ok(!web.list().includes("task.schema"));
      await assert.rejects(web.invoke("task.schema", {}), /Operation not found/);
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
    assert.equal(read.describe("task.create"), undefined);
    assert.equal(read.describe("task.search"), undefined);
    await assert.rejects(read.invoke("task.search", {}), /Operation not found/);
    assert.equal(read.describe("adr.list"), undefined);
    assert.equal(read.describe("software-system.list"), undefined);
    assert.equal(read.describe("repository.list"), undefined);
    assert.equal(await read.invoke("task.list", {}), "ok");
    assert.equal(await read.invoke("task.get", {}), "ok");
    await assert.rejects(read.invoke("task.relation.list", {}), /Operation failed/);
    await assert.rejects(read.invoke("task.create", {}), /Operation not found/);
    await assert.rejects(read.invoke("adr.list", {}), /Operation not found/);
    const both = clientFor(ops, grant({ types: ["test.task", "test.adr"] }));
    assert.equal(await both.invoke("task.relation.list", {}), "ok");
    const create = clientFor(ops, grant({ actions: ["read", "create"] }));
    const names = create.list();
    for (const n of ["task.create", "task.relation.link"]) assert.ok(names.includes(n));
    for (const n of ["task.upsert", "task.update", "task.delete", "task.relation.unlink"])
      assert.ok(!names.includes(n));
    assert.equal(await create.invoke("task.create", {}), "ok");
    await assert.rejects(create.invoke("task.upsert", {}), /Operation not found/);
    await assert.rejects(create.invoke("task.delete", {}), /Operation not found/);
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
    assert.ok(entity.list().includes("software-system.list"));
    assert.ok(entity.list().includes("software-system.create"));
    assert.ok(entity.list().includes("repository.list"));
    assert.ok(entity.list().includes("repository.create"));
    assert.ok(!entity.list().includes("template.describe"));
    assert.equal(await entity.invoke("software-system.create", {}), "ok");
    assert.equal(await entity.invoke("repository.create", {}), "ok");
    const legacy = clientFor(ops, grant({ types: ["software-system", "repository"], actions: ["read"] }));
    assert.ok(legacy.list().includes("software-system.list"));
    assert.ok(legacy.list().includes("repository.list"));
    const wildcard = clientFor(ops, grant({ types: ["*"], actions: ["read"] }));
    assert.ok(wildcard.list().includes("software-system.list"));
    assert.ok(wildcard.list().includes("repository.list"));
    assert.ok(!wildcard.list().includes("template.describe"));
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
    for (const name of ["task.list", "adr.list", "software-system.list", "repository.list"])
      assert.equal(await legacy.invoke(name, {}), "ok");
    assert.equal(await legacy.invoke("task.relation.list", {}), "ok");
    for (const name of ["template.describe", "mismatch.list"])
      await assert.rejects(legacy.invoke(name, {}), /Operation not found/);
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
      { ...binding, operations: [op("shared.list", "read", "shared.read", noop, "alpha.shared")] },
      binding,
    );
    registry.register(
      { ...binding, operations: [op("shared.other", "read", "shared.read", noop, "beta.shared")] },
      binding,
    );
  });
  await kernel.use(operations, async (ops) => {
    const denied = clientFor(ops, grant({ types: ["shared"], actions: ["read"] }));
    assert.deepEqual([...denied.list()], []);
    await assert.rejects(denied.invoke("shared.list", {}), /Operation not found/);
    await assert.rejects(denied.invoke("shared.other", {}), /Operation not found/);
    const alpha = clientFor(ops, grant({ types: ["alpha.shared"], actions: ["read"] }));
    assert.deepEqual([...alpha.list()], ["shared.list"]);
    assert.equal(alpha.describe("shared.other"), undefined);
    await assert.rejects(alpha.invoke("shared.other", {}), /Operation not found/);
  });
  await kernel.stop();
});
void test("client grant requires operation prefix to match registered entity kind", async () => {
  const kernel = makeKernel(makeHost().host);
  await kernel.start();
  await kernel.use(operations, async (ops) => {
    for (const types of [["mismatch"], ["other.kind"], ["*"]]) {
      const c = clientFor(ops, grant({ types }));
      assert.ok(!c.list().includes("mismatch.list"), `mismatch exposed for types ${types.join(",")}`);
      assert.equal(c.describe("mismatch.list"), undefined);
      await assert.rejects(c.invoke("mismatch.list", {}), /Operation not found/);
    }
  });
  await kernel.stop();
});

void test("client grant write actions map to upsert, update, delete, and types", async () => {
  const kernel = makeKernel(makeHost().host);
  await kernel.start();
  await kernel.use(operations, async (ops) => {
    const up = clientFor(ops, grant({ actions: ["read", "create", "update"], types: ["test.task", "test.adr"] }));
    for (const n of ["task.upsert", "task.update", "adr.create"]) assert.ok(up.list().includes(n));
    assert.equal(await up.invoke("task.upsert", {}), "ok");
    assert.equal(await up.invoke("adr.create", {}), "ok");
    await assert.rejects(up.invoke("task.delete", {}), /Operation not found/);
    const all = clientFor(ops, grant({ actions: ["read", "create", "update", "delete"], types: ["*"] }));
    assert.equal(await all.invoke("task.delete", {}), "ok");
    assert.equal(await all.invoke("task.relation.unlink", {}), "ok");
    assert.equal(await all.invoke("adr.create", {}), "ok");
  });
  await kernel.stop();
});
void test("client grants fail closed and use subject permissions, not host", async () => {
  const kernel = makeKernel(makeHost(DEFAULT_PERMS, { cli: ["adr.read"] }).host);
  await kernel.start();
  await kernel.use(operations, async (ops) => {
    const c = clientFor(ops, grant({ types: ["test.task", "test.adr"] }));
    assert.deepEqual([...c.list()], ["adr.list"]);
    assert.equal(await c.invoke("adr.list", {}), "ok");
    await assert.rejects(c.invoke("task.list", {}), /Operation not found/);
    const bad = [undefined, grant({ live: () => false }), grant({ actions: [] }), grant({ types: [] })];
    const more = [grant({ actions: ["write"] }), grant({ grantId: "" })];
    const rest = [grant({ workspaceId: "ws-b" }), grant({ revision: "2" })];
    for (const g of [...bad, ...more, ...rest]) {
      const b = clientFor(ops, g);
      assert.deepEqual(b.list(), []);
      assert.equal(b.describe("task.list"), undefined);
      await assert.rejects(b.invoke("task.list", {}), /Operation not found/);
    }
  });
  await kernel.stop();
  const unknown = makeKernel(makeHost(DEFAULT_PERMS, {}).host);
  await unknown.start();
  await unknown.use(operations, async (ops) => {
    const c = clientFor(ops, grant());
    assert.deepEqual(c.list(), []);
    await assert.rejects(c.invoke("task.list", {}), /Operation not found/);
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
  const graph = {
    read: (_sc: unknown, q: Query) => {
      calls.push(q);
      if (q.ids) return Promise.resolve({ items: rows.filter((r) => q.ids?.includes(`node:${r.value.id}`)) });
      if (q.edgeEndpointId) return Promise.resolve({ items: rows.filter((r) => r.kind === "edge") });
      return Promise.resolve({ items: rows });
    },
  } as unknown as Graph;
  const sig = new AbortController().signal;
  const edgeSnap = await readSnapshot(graph, {} as never, sig, 1, { edgeEndpointId: "task-1" }, ["task"]);
  assert.deepEqual([...edgeSnap.edges.keys()], ["e-task"]);
  assert.equal(calls.filter((q) => q.ids).length, 1);
  const full = await readSnapshot(graph, {} as never, sig, 1, 10, ["task"]);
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
      assert.equal(await client.invoke("task.list", {}), "ok");
      const expired = clientFor(ops, grant({ live: () => false }));
      await assert.rejects(expired.invoke("task.list", {}), /Operation not found/);
      assert.throws(() => clientFor(ops, grant({ unexpected: () => true })), /JSON data/);
      assert.throws(() => clientFor(ops, grant({ live: true })), /live/);
      controller.abort();
      await assert.rejects(client.invoke("task.list", {}), /Operation not found/);
    });
  } finally {
    await kernel.stop();
  }
});

function assertScopedTypeDetails(detail: { schema: GraphRow }) {
  assert.doesNotMatch(JSON.stringify(detail), /"adr"/);
  assert.deepEqual(detail.schema, {
    title: "Example task",
    idPrefix: "WK",
    relations: {
      in: ["reference"],
      out: ["reference"],
      managed: [],
      keyOnly: [],
      exact: [],
      endpoints: { reference: [["task"], ["task"]] },
      required: { reference: { target: ["task"], count: 2 } },
    },
    fields: ["title"],
    dag: {
      root: false,
      dependencies: [{ relationType: "reference", role: "reference", targets: ["task"], requiredForFillOnly: false }],
    },
    directedRelations: {
      outgoing: [{ from: "task", relation: "reference", to: "task" }],
      inverse: [{ from: "task", relation: "reference", to: "task" }],
    },
    keyEdge: { target: "task", relationType: "parent", optional: true, requiredForFill: true },
  });
  assert.deepEqual(detail, {
    ...detail,
    prerequisites: [
      { relation: "parent", targetTypes: ["task"], minCount: 1, requiredWhen: "fill" },
      { relation: "reference", targetTypes: ["task"], minCount: 2, requiredWhen: "always" },
    ],
    relations: [
      { relation: "reference", direction: "in", targetTypes: ["task"] },
      { relation: "reference", direction: "out", targetTypes: ["task"] },
    ],
  });
}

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
    visibleEntitySchemas: () => new Map(["requirement", "statement", "quote"].map((type) => [type, {}])),
    canPlanEntityWrite: () => true,
  };
  const typed = graphOperationsClient({ invoke: (_name, input) => typesOperation.handler(input, context) });
  const input = { type: "requirement" };
  await assert.rejects(typed.types({ type: "" }), /type/);
  const raw = await typesOperation.handler(input, context);
  assert.match(JSON.stringify(raw), /receipt-requirement-example/);
  assert.deepEqual(await typed.types(input), raw);
});

void test("types discovers enabled empty kinds and shares exact examples across CLI and MCP", async () => {
  const kernel = makeKernel(makeHost().host);
  await kernel.start();
  try {
    await kernel.use(operations, async (ops) => {
      const client = clientFor(ops, grant());
      const cli = (args: string[]) => runCli(args, { operations: client });
      assert.deepEqual((await cli(["ls", "--json"])).output, { types: [{ type: "task", title: "Example task" }] });
      assert.deepEqual((await cli(["types", "--query", "WK", "--json"])).output, {
        types: [{ type: "task", title: "Example task" }],
      });
      const result = await cli(["types", "task", "--json"]);
      assert.equal(result.exitCode, 0);
      const detail = graphTypesResult.parse(result.output);
      assert.ok("schema" in detail);
      const typed = graphOperationsClient(client);
      assert.deepEqual(await typed.types({ type: "task" }), detail);
      assertScopedTypeDetails(detail);
      assert.equal(detail.examples.cli, "madarch types task --json");
      assert.deepEqual(detail.examples.mcp, { name: "madarch_types", arguments: { type: "task" } });
      assert.deepEqual((await cli(detail.examples.cli.split(" ").slice(1))).output, detail);
      const { name, arguments: args } = detail.examples.mcp;
      assert.deepEqual(await invokeTool(client, name, args, AbortSignal.timeout(1000)), detail);
      const denied = await typed.types({ type: "adr" });
      assert.deepEqual(denied, await typed.types({ type: "nonexistent" }));
      assert.deepEqual(await typed.types({ query: "adr" }), { types: [] });
      const empty = clientFor(ops, grant({ types: ["test.repository"] }));
      assert.deepEqual(await graphOperationsClient(empty).types(), { types: [] });
    });
  } finally {
    await kernel.stop();
  }
});
