import { runCli } from "../plugins/interface/cli/src/index.ts";
import { invokeTool } from "../plugins/interface/mcp/src/tools.ts";
import { typesOperation } from "../plugins/data/graph-operations/src/types.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { operations } from "../packages/contracts/operations/src/index.ts";
import type { OperationProvider, OperationSpec, Operations } from "../packages/contracts/operations/src/index.ts";
import type { Graph, Query } from "../packages/contracts/graph/src/index.ts";
import { readSnapshot } from "../packages/entity-runtime/src/index.ts";
import { snapshotOf } from "../packages/graph-query/src/snapshot.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import type { Plugin, ServiceToken } from "../packages/plugin-api/src/index.ts";

type Binding = { readonly token: ServiceToken<OperationProvider>; readonly owner: string; readonly prefix: string };
const noop: OperationSpec["handler"] = () => Promise.resolve("ok");
const schema = { type: "object", additionalProperties: false } as const;
const DEFAULT_PERMS = ["task.read", "task.write", "adr.read", "adr.write", "graph.read"];
function makeHost(p = DEFAULT_PERMS, subjects: Record<string, readonly string[]> = { cli: p }) {
  const signal = new AbortController().signal;
  const base = { principal: { id: "alice" }, workspaceId: "ws-a", revision: "1", permissions: p, opaque: {}, signal };
  return { host: { current: () => base, subscribe: () => () => {}, permissionsFor: (id: string) => subjects[id] } };
}
function op(name: string, mode: "read" | "write", permission: string, handler = noop): OperationSpec {
  return { name, description: name, permission, inputSchema: schema, optionalInput: true, mode, handler };
}
function providerPlugin(t: ServiceToken<OperationProvider>, o: string, p: string, s: OperationSpec[]): Plugin {
  return {
    manifest: { version: "0.1.0", id: o, requires: [], provides: [t] },
    setup: (ctx) => void ctx.provide(t, { owner: o, prefix: p, operations: s }),
  };
}
const taskToken: ServiceToken<OperationProvider> = { name: "task.ops", version: "1.0.0" };
const adrToken: ServiceToken<OperationProvider> = { name: "adr.ops", version: "1.0.0" };
const graphToken: ServiceToken<OperationProvider> = { name: "graph.ops", version: "1.0.0" };
function makeKernel(host: ReturnType<typeof makeHost>["host"], strict = false) {
  const bindings: Binding[] = [
    { token: taskToken, owner: "task-owner", prefix: "task" },
    { token: adrToken, owner: "adr-owner", prefix: "adr" },
    { token: graphToken, owner: "graph-owner", prefix: "graph" },
  ];
  const nested =
    (n: string): OperationSpec["handler"] =>
    (_i, c) =>
      c.invoke ? c.invoke(n, {}) : Promise.reject(new Error("missing invoke"));
  const typeOf = (n: string) => n.slice(0, n.indexOf("."));
  const read = (n: string, sub?: string) => op(n, "read", `${typeOf(n)}.read`, sub ? nested(sub) : noop);
  const write = (n: string) => op(n, "write", `${typeOf(n)}.write`);
  const w = (x: string) => write(`task.${x}`);
  const task = [read("task.list"), read("task.get", "task.list"), read("task.relation.list", "adr.list")];
  task.push(...["create", "upsert", "update", "delete", "relation.link", "relation.unlink"].map(w));
  const graph = [...["schema", "search", "show", "text"].map((x) => read(`graph.${x}`)), typesOperation];
  const describeType = (type: string) => ({
    ...op(`${type}.schema`, "read", `${type}.read`, async () => ({ title: `Example ${type}`, fields: ["title"] })),
    entityKind: `doc.${type}`,
  });
  task.push(describeType("task"));
  const plugins = [
    providerPlugin(taskToken, "task-owner", "task", task),
    providerPlugin(adrToken, "adr-owner", "adr", [read("adr.list"), write("adr.create"), describeType("adr")]),
    providerPlugin(graphToken, "graph-owner", "graph", graph),
  ];
  const grants: Record<string, { read?: Plugin["manifest"]["provides"]; provide?: Plugin["manifest"]["provides"] }> = {
    operations: { read: bindings.map((b) => b.token), provide: [operations] },
  };
  for (const b of bindings) grants[b.owner] = { provide: [b.token] };
  const validator = createContractValidator({ mode: strict ? "strict" : "boundary" });
  return createKernel({
    plugins: [...plugins, createOperations({ host, providers: bindings, validator })],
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
  types: ["task"],
  live: () => true,
  ...over,
});
function clientFor(ops: Operations, g: unknown): Operations {
  const c = ops.forClient?.(g as never);
  if (!c) throw new Error("missing forClient");
  return c;
}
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
      "task.schema",
    ]);
    assert.equal(read.describe("task.create"), undefined);
    assert.equal(read.describe("adr.list"), undefined);
    assert.equal(await read.invoke("task.list", {}), "ok");
    assert.equal(await read.invoke("task.get", {}), "ok");
    await assert.rejects(read.invoke("task.relation.list", {}), /Operation failed/);
    await assert.rejects(read.invoke("task.create", {}), /Operation not found/);
    await assert.rejects(read.invoke("adr.list", {}), /Operation not found/);
    const both = clientFor(ops, grant({ types: ["task", "adr"] }));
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
void test("client grant write actions map to upsert, update, delete, and types", async () => {
  const kernel = makeKernel(makeHost().host);
  await kernel.start();
  await kernel.use(operations, async (ops) => {
    const up = clientFor(ops, grant({ actions: ["read", "create", "update"], types: ["task", "adr"] }));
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
    const c = clientFor(ops, grant({ types: ["task", "adr"] }));
    assert.deepEqual([...c.list()], ["adr.list", "adr.schema"]);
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

void test("types discovers enabled empty kinds and shares exact examples across CLI and MCP", async () => {
  const kernel = makeKernel(makeHost().host);
  await kernel.start();
  try {
    await kernel.use(operations, async (ops) => {
      const client = clientFor(ops, grant());
      const cli = (args: string[]) => runCli(args, { operations: client });
      assert.deepEqual((await cli(["ls", "--json"])).output, { types: [{ type: "task", title: "Example task" }] });
      assert.deepEqual((await cli(["types", "--query", "EXAMPLE", "--json"])).output, {
        types: [{ type: "task", title: "Example task" }],
      });
      const result = await cli(["types", "task", "--json"]);
      assert.equal(result.exitCode, 0);
      const detail = result.output as {
        schema: unknown;
        examples: { cli: string; mcp: { name: string; arguments: { type: string } } };
      };
      assert.deepEqual(detail.schema, { title: "Example task", fields: ["title"] });
      assert.deepEqual((await cli(detail.examples.cli.split(" ").slice(1))).output, detail);
      const { name, arguments: args } = detail.examples.mcp;
      assert.deepEqual(await invokeTool(client, name, args, AbortSignal.timeout(1000)), detail);
      const denied = await client.invoke("graph.types", { type: "adr" });
      assert.deepEqual(denied, await client.invoke("graph.types", { type: "nonexistent" }));
      assert.deepEqual(await client.invoke("graph.types", { query: "adr" }), { types: [] });
      const empty = clientFor(ops, grant({ types: ["unregistered"] }));
      assert.deepEqual(await empty.invoke("graph.types", {}), { types: [] });
    });
  } finally {
    await kernel.stop();
  }
});
