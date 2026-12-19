import { test } from "node:test";
import assert from "node:assert/strict";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { graph } from "../packages/contracts/graph/src/index.ts";
import type { Graph } from "../packages/contracts/graph/src/index.ts";
import { operations } from "../packages/contracts/operations/src/index.ts";
import { createOperations } from "../plugins/operations/src/index.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";

function notifyListeners(listeners: Set<() => void>) {
  for (const listener of listeners) listener();
}
function fixture() {
  let id = "a";
  const revision = "1";
  let permissions = ["graph.read", "graph.apply"];
  const controller = new AbortController();
  let expired = false;
  const listeners = new Set<() => void>();
  const notify = () => {
    notifyListeners(listeners);
  };
  const provider = {
    current: () => ({
      scope: { graphId: id, subject: "alice", revision },
      permissions: expired ? [] : permissions,
      signal: controller.signal,
    }),
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  return {
    provider,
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
        changes.map((change) => change.value),
      );
    },
    async read(scope, query, signal) {
      await wait(signal);
      const items = data.get(scope.graphId) ?? [];
      return {
        items: query.cursor ? items.slice(1) : items.slice(0, 1),
        ...(items.length > 1 && !query.cursor ? { cursor: "next" } : {}),
      };
    },
  };
  return {
    backend,
    data,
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
    assert.equal(ops.describe("storage.v1"), undefined);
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
