import { test } from "node:test";
import assert from "node:assert/strict";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { graph, type Graph, type Scope } from "../packages/contracts/graph/src/index.ts";
import { operations, type OperationContext } from "../packages/contracts/operations/src/index.ts";
import { createOperations } from "../plugins/operations/src/index.ts";
import { createGraphOperations, graphOperations } from "../plugins/graph-operations/src/index.ts";
import { CursorStore } from "../plugins/graph-operations/src/cursors.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";

type Mode = "pre-commit" | "post-commit" | "lost-confirm";

function deferred() {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

function makeSimpleHost() {
  let perms = ["graph.read", "graph.apply"];
  const ctrl = new AbortController();
  const listeners = new Set<() => void>();
  const host = {
    current: () => ({
      principal: { id: "alice" },
      workspaceId: "a",
      revision: "1",
      permissions: perms,
      opaque: {},
      signal: ctrl.signal,
    }),
    subscribe: (l: () => void) => {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
  };
  const revoke = () => {
    perms = [];
    for (const l of [...listeners]) l();
  };
  return { host, revoke };
}

const scopeFromCtx = (ctx: OperationContext): Scope => ({
  graphId: ctx.workspaceId,
  subject: ctx.principal.id,
  revision: ctx.revision,
});

function makeCommitCase(mode: Mode) {
  const { host, revoke } = makeSimpleHost();
  const entered = deferred();
  const resume = deferred();
  let writes = 0;
  const backend: Graph = {
    async apply(_scope, _reqId, changes, signal) {
      if (mode === "pre-commit") {
        entered.release();
        await resume.promise;
        signal.throwIfAborted();
      }
      writes += changes.length;
      entered.release();
      await resume.promise;
      if (mode === "lost-confirm") throw new Error("Commit confirmation lost");
    },
    read: async () => Promise.resolve({ items: [] }),
  };
  const gPlugin: Plugin = {
    manifest: { id: "graph", requires: [], provides: [graph.name] },
    setup: (ctx) => {
      ctx.provide(graph, backend);
    },
  };
  const resolveScope = scopeFromCtx;
  const kernel = createKernel({
    plugins: [
      gPlugin,
      createGraphOperations({ resolveScope, onAccessChange: host.subscribe }),
      createOperations({ host, providers: [{ token: graphOperations, owner: "graph-operations", prefix: "graph" }] }),
    ],
    grants: {
      graph: { provide: [graph.name] },
      "graph-operations": { read: [graph.name], provide: [graphOperations.name] },
      operations: { read: [graphOperations.name], provide: [operations.name] },
    },
  });
  return { kernel, entered, resume, revoke, writes: () => writes };
}

async function runMode(mode: Mode) {
  const c = makeCommitCase(mode);
  await c.kernel.start();
  await c.kernel.use(operations, async (ops) => {
    const p = ops.invoke("graph.apply", { requestId: "1", changes: [{ kind: "node", value: { id: "1" } }] });
    await c.entered.promise;
    c.revoke();
    c.resume.release();
    if (mode === "pre-commit") {
      await assert.rejects(p);
      assert.equal(c.writes(), 0);
    } else if (mode === "post-commit") {
      assert.deepEqual(await p, { outcome: "committed" });
      assert.equal(c.writes(), 1);
    } else await assert.rejects(p, /Commit confirmation lost/);
  });
  await c.kernel.stop();
}

void test("commit boundary preserves rollback, confirmed success, and unknown outcome", async () => {
  await runMode("pre-commit");
  await runMode("post-commit");
  await runMode("lost-confirm");
});

void test("bounded cursor store evicts oldest and refuses save after stop", () => {
  const store = new CursorStore(2);
  const scope: Scope = { graphId: "a", subject: "alice", revision: "1" };
  const signal = new AbortController().signal;
  const c1 = store.save({ items: [], cursor: "r1" }, scope, signal).cursor;
  const c2 = store.save({ items: [], cursor: "r2" }, scope, signal).cursor;
  const c3 = store.save({ items: [], cursor: "r3" }, scope, signal).cursor;
  assert.ok(c1 && c2 && c3);
  assert.throws(() => store.resolve({ cursor: c1 }, scope));
  assert.equal(store.resolve({ cursor: c2 }, scope).cursor, "r2");
  store.stop();
  assert.equal(store.save({ items: [], cursor: "r4" }, scope, signal).cursor, undefined);
  assert.throws(() => store.resolve({ cursor: c3 }, scope));
});

async function startStandalone(backend: Graph) {
  const gPlugin: Plugin = {
    manifest: { id: "graph", requires: [], provides: [graph.name] },
    setup: (ctx) => {
      ctx.provide(graph, backend);
    },
  };
  const k = createKernel({
    plugins: [gPlugin, createGraphOperations({ resolveScope: scopeFromCtx, onAccessChange: () => () => {} })],
    grants: {
      graph: { provide: [graph.name] },
      "graph-operations": { read: [graph.name], provide: [graphOperations.name] },
    },
  });
  await k.start();
  return k;
}

void test("graph-operations requires onAccessChange and runs without operations.v1", async () => {
  assert.throws(() =>
    createGraphOperations({ resolveScope: scopeFromCtx } as unknown as Parameters<typeof createGraphOperations>[0]),
  );
  const k = await startStandalone({
    apply: async () => Promise.resolve(),
    read: async () => Promise.resolve({ items: [] }),
  });
  await k.use(graphOperations, (p) => {
    assert.equal(p.owner, "graph-operations");
    assert.equal(p.prefix, "graph");
  });
  await k.stop();
});

void test("stopped graph-operations refuses retained apply and read handlers", async () => {
  let calls = 0;
  const k = await startStandalone({
    apply: async () => {
      calls += 1;
      await Promise.resolve();
    },
    read: async () => {
      calls += 1;
      return Promise.resolve({ items: [] });
    },
  });
  const saved = await k.use(graphOperations, (p) => p);
  await k.stop();
  const ctx: OperationContext = {
    principal: { id: "alice" },
    workspaceId: "a",
    revision: "1",
    opaque: {},
    signal: new AbortController().signal,
  };
  const readOp = saved.operations.find((o) => o.name === "graph.read");
  const applyOp = saved.operations.find((o) => o.name === "graph.apply");
  assert.ok(readOp && applyOp);
  await assert.rejects(applyOp.handler({ requestId: "1", changes: [] }, ctx), /stopped/);
  await assert.rejects(readOp.handler({}, ctx), /stopped/);
  assert.equal(calls, 0);
});
