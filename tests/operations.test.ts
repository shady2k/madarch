import { test } from "node:test";
import assert from "node:assert/strict";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { graph, type Graph } from "../packages/contracts/graph/src/index.ts";
import { operations } from "../packages/contracts/operations/src/index.ts";
import { createOperations } from "../plugins/operations/src/index.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";
function subscription(listeners: Set<() => void>) {
  return (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
}
function fixture() {
  let id = "a";
  const revision = "1";
  let permissions = ["graph.read", "graph.apply"];
  const controller = new AbortController();
  let expired = false;
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };
  const provider = {
    current: () => ({
      scope: { graphId: id, subject: "alice", revision },
      permissions: expired ? [] : permissions,
      signal: controller.signal,
    }),
    subscribe: subscription(listeners),
  };
  return {
    provider,
    listeners,
    graph: (value: string) => {
      id = value;
      notify();
    },
    revoke: () => {
      permissions = [];
      notify();
    },
    expire: () => {
      expired = true;
      notify();
    },
    restore: () => {
      expired = false;
      permissions = ["graph.read", "graph.apply"];
      notify();
    },
  };
}
function deferred() {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}
function store() {
  const data = new Map<string, unknown[]>();
  const cursors = new Map<string, string>();
  const received: (string | undefined)[] = [];
  const entered = deferred();
  const resume = deferred();
  let pause = false;
  const wait = async (signal: AbortSignal) => {
    if (pause) {
      entered.release();
      await resume.promise;
    }
    signal.throwIfAborted();
  };
  const backend: Graph = {
    async apply(scope, _requestId, changes, signal) {
      await wait(signal);
      data.set(
        scope.graphId,
        changes.map((change) => (change.kind === "node" && typeof change.value === "string" ? change.value : change)),
      );
    },
    async read(scope, query, signal) {
      await wait(signal);
      received.push(query.cursor);
      const key = JSON.stringify(scope);
      if (query.cursor && cursors.get(query.cursor) !== key) throw new Error("Invalid cursor");
      const items = data.get(scope.graphId) ?? [];
      const cursor = `${key}:${crypto.randomUUID()}`;
      if (!query.cursor && items.length > 1) cursors.set(cursor, key);
      return {
        items: query.cursor ? items.slice(1) : items.slice(0, 1),
        ...(items.length > 1 && !query.cursor ? { cursor } : {}),
      };
    },
  };
  return {
    backend,
    data,
    cursors,
    received,
    entered,
    resume,
    pause: () => {
      pause = true;
    },
  };
}
function setup(backend: Graph, provider: ReturnType<typeof fixture>["provider"]) {
  const plugin: Plugin = {
    manifest: { id: "graph", requires: [], provides: [graph.name] },
    setup(ctx) {
      ctx.provide(graph, backend);
    },
  };
  return createKernel({
    plugins: [plugin, createOperations(provider)],
    grants: {
      graph: { provide: [graph.name] },
      operations: { read: [graph.name], provide: [operations.name] },
    },
  });
}
void test("isolates graphs and cursor scopes", async () => {
  const f = fixture();
  const s = store();
  const kernel = setup(s.backend, f.provider);
  await kernel.start();
  await kernel.use(operations, async (ops) => {
    assert.deepEqual(ops.list(), ["graph.read", "graph.apply"]);
    await ops.invoke("graph.apply", {
      requestId: "1",
      changes: [
        { kind: "node", value: "a1" },
        { kind: "node", value: "a2" },
      ],
    });
    const page = (await ops.invoke("graph.read", {})) as { items: string[]; cursor: string };
    assert.deepEqual(page.items, ["a1"]);
    f.revoke();
    assert.deepEqual(ops.list(), []);
    await assert.rejects(ops.invoke("graph.read", { cursor: page.cursor }));
    await assert.rejects(ops.invoke("graph.apply", { requestId: "2", changes: [] }));
    f.restore();
    await assert.rejects(ops.invoke("graph.read", { cursor: page.cursor }));
    const fresh = (await ops.invoke("graph.read", {})) as { cursor: string };
    assert.notEqual(fresh.cursor, page.cursor);
    f.graph("b");
    assert.deepEqual(((await ops.invoke("graph.read", {})) as { items: string[] }).items, []);
    await assert.rejects(ops.invoke("graph.read", { cursor: page.cursor }));
    await assert.rejects(ops.invoke("storage.v1", {}));
  });
  await kernel.stop();
});
async function cancellation(name: "graph.read" | "graph.apply", revoke: boolean, expire = false) {
  const f = fixture();
  const s = store();
  const kernel = setup(s.backend, f.provider);
  await kernel.start();
  await kernel.use(operations, async (ops) => {
    const controller = new AbortController();
    s.pause();
    const running = ops.invoke(name, { requestId: "1", changes: [{ kind: "node", value: "bad" }] }, controller.signal);
    await s.entered.promise;
    if (expire) f.expire();
    else if (revoke) f.revoke();
    else controller.abort();
    s.resume.release();
    await assert.rejects(running);
    assert.equal(s.data.size, 0);
  });
  await kernel.stop();
}
void test("revocation cancels in-flight reads and writes", async () => {
  await cancellation("graph.read", true);
  await cancellation("graph.apply", true);
});
void test("expiry cancels in-flight reads and writes", async () => {
  await cancellation("graph.read", false, true);
  await cancellation("graph.apply", false, true);
});
void test("abort cancels in-flight reads and writes", async () => {
  await cancellation("graph.read", false);
  await cancellation("graph.apply", false);
});

void test("subscription is released on stop", async () => {
  const f = fixture();
  const kernel = setup(store().backend, f.provider);
  await kernel.start();
  assert.equal(f.listeners.size, 1);
  await kernel.stop();
  assert.equal(f.listeners.size, 0);
});
void test("expiry permanently invalidates cursors and visibility", async () => {
  const f = fixture();
  const kernel = setup(store().backend, f.provider);
  await kernel.start();
  await kernel.use(operations, async (ops) => {
    await ops.invoke("graph.apply", {
      requestId: "1",
      changes: [
        { kind: "node", value: "a" },
        { kind: "node", value: "b" },
      ],
    });
    const old = (await ops.invoke("graph.read", {})) as { cursor: string };
    f.expire();
    assert.deepEqual(ops.list(), []);
    assert.equal(ops.describe("graph.read"), undefined);
    await assert.rejects(ops.invoke("graph.read", { cursor: old.cursor }));
    f.restore();
    await assert.rejects(ops.invoke("graph.read", { cursor: old.cursor }));
    const fresh = (await ops.invoke("graph.read", {})) as { cursor: string };
    assert.notEqual(fresh.cursor, old.cursor);
    assert.deepEqual(((await ops.invoke("graph.read", { cursor: fresh.cursor })) as { items: string[] }).items, ["b"]);
  });
  await kernel.stop();
});
void test("isolates graph structures and validates cursors", async () => {
  const f = fixture();
  const s = store();
  const kernel = setup(s.backend, f.provider);
  await kernel.start();
  await kernel.use(operations, async (ops) => {
    const write = (label: string) =>
      ops.invoke("graph.apply", {
        requestId: label,
        changes: [
          { kind: "node", value: { id: "1", label } },
          { kind: "node", value: { id: "2", label } },
          { kind: "edge", value: { from: "1", to: "2", label } },
        ],
      });
    await write("a");
    const a = (await ops.invoke("graph.read", {})) as { cursor: string };
    const issued = [...s.cursors.keys()].at(-1);
    await ops.invoke("graph.read", { cursor: a.cursor });
    assert.equal(s.received.at(-1), issued);
    const calls = s.received.length;
    await assert.rejects(ops.invoke("graph.read", { cursor: a.cursor + "x" }));
    assert.equal(s.received.length, calls);
    f.graph("b");
    await write("b");
    await assert.rejects(ops.invoke("graph.read", { cursor: a.cursor }));
    assert.equal(s.received.length, calls);
    await assert.rejects(s.backend.read(f.provider.current().scope, { cursor: issued }, new AbortController().signal));
    assert.deepEqual(s.data.get("a"), [
      { kind: "node", value: { id: "1", label: "a" } },
      { kind: "node", value: { id: "2", label: "a" } },
      { kind: "edge", value: { from: "1", to: "2", label: "a" } },
    ]);
    assert.notDeepEqual(s.data.get("a"), s.data.get("b"));
  });
  await kernel.stop();
});
