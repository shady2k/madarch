import assert from "node:assert/strict";
import { test } from "node:test";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { operations } from "../packages/contracts/operations/src/index.ts";
import type { OperationProvider, OperationSpec, Operations } from "../packages/contracts/operations/src/index.ts";
import { snapshotOf } from "../packages/graph-query/src/snapshot.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import type { Plugin, ServiceToken } from "../packages/plugin-api/src/index.ts";

type Binding = { readonly token: ServiceToken<OperationProvider>; readonly owner: string; readonly prefix: string };
const noop: OperationSpec["handler"] = () => Promise.resolve("ok");
const schema = { parse: (i: unknown) => i ?? {} };
function makeHost(perms = ["task.read", "task.write", "adr.read", "adr.write", "graph.read"]) {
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
    },
  };
}
function op(name: string, mode: "read" | "write", permission: string): OperationSpec {
  return { name, description: name, permission, inputSchema: schema, mode, handler: noop };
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
  const plugins = [
    providerPlugin(taskToken, "task-owner", "task", [
      op("task.list", "read", "task.read"),
      op("task.get", "read", "task.read"),
      op("task.relation.list", "read", "task.read"),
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
void test("client grant read actions and types restrict visibility and invocation", async () => {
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
    await assert.rejects(read.invoke("task.create", {}), /Operation not found/);
    await assert.rejects(read.invoke("adr.list", {}), /Operation not found/);
    const create = clientFor(ops, grant({ actions: ["read", "create"] }));
    const names = create.list();
    assert.ok(names.includes("task.create"));
    assert.ok(names.includes("task.relation.link"));
    assert.ok(!names.includes("task.upsert"));
    assert.ok(!names.includes("task.update"));
    assert.ok(!names.includes("task.delete"));
    assert.ok(!names.includes("task.relation.unlink"));
    assert.equal(await create.invoke("task.create", {}), "ok");
    await assert.rejects(create.invoke("task.upsert", {}), /Operation not found/);
    await assert.rejects(create.invoke("task.update", {}), /Operation not found/);
    await assert.rejects(create.invoke("task.delete", {}), /Operation not found/);
    await assert.rejects(create.invoke("task.relation.unlink", {}), /Operation not found/);
  });
  await kernel.stop();
});
void test("client grant write actions map to upsert, update, delete, and types", async () => {
  const kernel = makeKernel(makeHost().host);
  await kernel.start();
  await kernel.use(operations, async (ops) => {
    const up = clientFor(ops, grant({ actions: ["read", "create", "update"], types: ["task", "adr"] }));
    assert.ok(up.list().includes("task.upsert"));
    assert.ok(up.list().includes("task.update"));
    assert.ok(up.list().includes("adr.create"));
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
void test("client grants fail closed and intersect host permissions", async () => {
  const kernel = makeKernel(makeHost().host);
  await kernel.start();
  await kernel.use(operations, async (ops) => {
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
      const c = clientFor(ops, g);
      assert.deepEqual(c.list(), []);
      assert.equal(c.describe("task.list"), undefined);
      await assert.rejects(c.invoke("task.list", {}), /Operation not found/);
    }
  });
  await kernel.stop();
  const restricted = makeKernel(makeHost(["task.read"]).host);
  await restricted.start();
  await restricted.use(operations, async (ops) => {
    const c = clientFor(ops, grant({ actions: ["read", "create"] }));
    assert.deepEqual([...c.list()].sort(), ["task.get", "task.list", "task.relation.list"]);
    assert.equal(await c.invoke("task.list", {}), "ok");
    await assert.rejects(c.invoke("task.create", {}), /Operation not found/);
  });
  await restricted.stop();
});
void test("snapshotOf filters forbidden node types and their edges", () => {
  const items = [
    { kind: "node", value: { id: "task-1", entityType: "task", title: "Task" } },
    { kind: "node", value: { id: "adr-1", entityType: "adr", title: "ADR" } },
    {
      kind: "edge",
      value: { id: "e-task", fromId: "task-1", toId: "task-1", relationType: "depends_on", active: true },
    },
    { kind: "edge", value: { id: "e-cross", fromId: "task-1", toId: "adr-1", relationType: "blocks", active: true } },
  ];
  const filtered = snapshotOf(items, ["task"]);
  assert.deepEqual([...filtered.nodes.keys()], ["task-1"]);
  assert.deepEqual([...filtered.edges.keys()], ["e-task"]);
  assert.equal(snapshotOf(items, ["*"]).nodes.size, 2);
  assert.equal(snapshotOf(items, []).nodes.size, 0);
});
