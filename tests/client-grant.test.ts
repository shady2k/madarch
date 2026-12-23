import assert from "node:assert/strict";
import { test } from "node:test";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { operations } from "../packages/contracts/operations/src/index.ts";
import type { OperationProvider, OperationSpec, Operations } from "../packages/contracts/operations/src/index.ts";
import type { Graph, Query } from "../packages/contracts/graph/src/index.ts";
import { readSnapshot } from "../packages/entity-runtime/src/index.ts";
import { snapshotOf } from "../packages/graph-query/src/snapshot.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import type { Plugin, ServiceToken } from "../packages/plugin-api/src/index.ts";

type Binding = { readonly token: ServiceToken<OperationProvider>; readonly owner: string; readonly prefix: string };
const noop: OperationSpec["handler"] = () => Promise.resolve("ok");
const schema = { parse: (i: unknown) => i ?? {} };
const DEFAULT_PERMS = ["task.read", "task.write", "adr.read", "adr.write", "graph.read"];
function makeHost(perms = DEFAULT_PERMS, subjects: Record<string, readonly string[]> = { cli: perms }) {
  const listeners = new Set<(c?: { workspaceId?: string; principalId?: string }) => void>();
  const signal = new AbortController().signal;
  return {
    host: {
      current: () => ({
        principal: { id: "alice" },
        workspaceId: "ws-a",
        revision: "1",
        permissions: perms,
        opaque: {},
        signal,
      }),
      subscribe: (l: (c?: { workspaceId?: string; principalId?: string }) => void) => {
        listeners.add(l);
        return () => {
          listeners.delete(l);
        };
      },
      permissionsFor: (id: string) => subjects[id],
    },
  };
}
function op(name: string, mode: "read" | "write", permission: string, handler = noop): OperationSpec {
  return { name, description: name, permission, inputSchema: schema, mode, handler };
}
function providerPlugin(
  token: ServiceToken<OperationProvider>,
  owner: string,
  prefix: string,
  specs: OperationSpec[],
): Plugin {
  return {
    manifest: { id: owner, requires: [], provides: [token.name] },
    setup: (ctx) => {
      ctx.provide(token, { owner, prefix, operations: specs });
    },
  };
}
function makeKernel(host: ReturnType<typeof makeHost>["host"]) {
  const taskToken: ServiceToken<OperationProvider> = { name: "task.ops", version: "1.0.0" };
  const adrToken: ServiceToken<OperationProvider> = { name: "adr.ops", version: "1.0.0" };
  const graphToken: ServiceToken<OperationProvider> = { name: "graph.ops", version: "1.0.0" };
  const bindings: Binding[] = [
    { token: taskToken, owner: "task-owner", prefix: "task" },
    { token: adrToken, owner: "adr-owner", prefix: "adr" },
    { token: graphToken, owner: "graph-owner", prefix: "graph" },
  ];
  const nested =
    (n: string): OperationSpec["handler"] =>
    (_i, c) =>
      c.invoke ? c.invoke(n, {}) : Promise.reject(new Error("missing invoke"));
  const plugins = [
    providerPlugin(taskToken, "task-owner", "task", [
      op("task.list", "read", "task.read"),
      op("task.get", "read", "task.read", nested("task.list")),
      op("task.relation.list", "read", "task.read", nested("adr.list")),
      op("task.create", "write", "task.write"),
      op("task.upsert", "write", "task.write"),
      op("task.update", "write", "task.write"),
      op("task.delete", "write", "task.write"),
      op("task.relation.link", "write", "task.write"),
      op("task.relation.unlink", "write", "task.write"),
    ]),
    providerPlugin(adrToken, "adr-owner", "adr", [
      op("adr.list", "read", "adr.read"),
      op("adr.create", "write", "adr.write"),
    ]),
    providerPlugin(graphToken, "graph-owner", "graph", [
      op("graph.schema", "read", "graph.read"),
      op("graph.search", "read", "graph.read"),
      op("graph.show", "read", "graph.read"),
      op("graph.text", "read", "graph.read"),
    ]),
  ];
  const grants: Record<string, { read?: string[]; provide?: string[] }> = {
    operations: { read: bindings.map((b) => b.token.name), provide: [operations.name] },
  };
  for (const b of bindings) grants[b.owner] = { provide: [b.token.name] };
  return createKernel({ plugins: [...plugins, createOperations({ host, providers: bindings })], grants });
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
      "task.get",
      "task.list",
      "task.relation.list",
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
    assert.deepEqual([...c.list()], ["adr.list"]);
    assert.equal(await c.invoke("adr.list", {}), "ok");
    await assert.rejects(c.invoke("task.list", {}), /Operation not found/);
    const bad = [
      undefined,
      grant({ live: () => false }),
      grant({ actions: [] }),
      grant({ types: [] }),
      grant({ actions: ["write"] }),
      grant({ grantId: "" }),
      grant({ workspaceId: "ws-b" }),
      grant({ revision: "2" }),
    ];
    for (const g of bad) {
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
  const items = rows.map((r) => r);
  assert.deepEqual([...snapshotOf(items, ["task"]).nodes.keys()], ["task-1", "task-2"]);
  assert.deepEqual([...snapshotOf(items, ["task"]).edges.keys()], ["e-task"]);
  assert.equal(snapshotOf(items, ["*"]).nodes.size, 3);
  assert.equal(snapshotOf(items, []).nodes.size, 0);
});
