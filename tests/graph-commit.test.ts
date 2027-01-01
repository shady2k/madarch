import { graphOperation } from "../packages/contracts/graph/src/operations.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { graph, type ApplyOutcome, type Graph, type Scope } from "../packages/contracts/graph/src/index.ts";
import { operations, type OperationContext } from "../packages/contracts/operations/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createGraphOperations, graphOperations } from "../plugins/data/graph-operations/src/index.ts";
import { CursorStore } from "../plugins/data/graph-operations/src/cursors.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";

type Mode =
  | "pre-commit"
  | "post-commit"
  | "lost-confirm"
  | "lost-confirm-reject"
  | "structured-reject"
  | "invalid-resolve";

const EXPECTED: Readonly<Record<Mode, { outcome: ApplyOutcome["outcome"]; writes: number }>> = {
  "pre-commit": { outcome: "rolled_back", writes: 0 },
  "post-commit": { outcome: "committed", writes: 1 },
  "lost-confirm": { outcome: "unknown", writes: 1 },
  "lost-confirm-reject": { outcome: "unknown", writes: 1 },
  "structured-reject": { outcome: "rolled_back", writes: 0 },
  "invalid-resolve": { outcome: "unknown", writes: 1 },
};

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

function settleMode(mode: Mode, signal: AbortSignal): ApplyOutcome | undefined {
  if (mode === "pre-commit") return signal.aborted ? { outcome: "rolled_back" } : { outcome: "committed" };
  if (mode === "structured-reject") throw Object.assign(new Error("Rolled back"), { outcome: "rolled_back" });
  if (mode === "lost-confirm") return { outcome: "unknown" };
  if (mode === "lost-confirm-reject") throw new Error("Commit confirmation lost");
  if (mode === "invalid-resolve") return undefined;
  return { outcome: "committed" };
}

function makeCommitCase(mode: Mode) {
  const { host, revoke } = makeSimpleHost();
  const entered = deferred();
  const resume = deferred();
  let writes = 0;
  const backend: Graph = {
    async apply(_scope, _reqId, changes, signal) {
      const preCommit = mode === "pre-commit" || mode === "structured-reject";
      if (!preCommit) writes += changes.length;
      entered.release();
      await resume.promise;
      return settleMode(mode, signal) as ApplyOutcome;
    },
    read: async () => Promise.resolve({ items: [] }),
  };
  const gPlugin: Plugin = {
    manifest: { version: "0.1.0", id: "graph", requires: [], provides: [graph] },
    setup: (ctx) => {
      ctx.provide(graph, backend);
    },
  };
  const kernel = createKernel({
    plugins: [
      gPlugin,
      createGraphOperations({ resolveScope: scopeFromCtx, onAccessChange: host.subscribe }),
      createOperations({
        validator: createContractValidator(),
        host,
        providers: [{ token: graphOperations, owner: "graph-operations", prefix: "graph" }],
      }),
    ],
    grants: {
      graph: { provide: [graph] },
      "graph-operations": { read: [graph], provide: [graphOperations] },
      operations: { read: [graphOperations], provide: [operations] },
    },
  });
  return { kernel, entered, resume, revoke, writes: () => writes };
}

async function runMode(mode: Mode) {
  const c = makeCommitCase(mode);
  const want = EXPECTED[mode];
  await c.kernel.start();
  await c.kernel.use(operations, async (ops) => {
    const p = graphOperation.apply.call(ops, {
      requestId: "1",
      changes: [{ kind: "support", value: { id: "1", fact: "x", validFrom: "2026-01-01T00:00:00Z" } }],
    });
    await c.entered.promise;
    c.revoke();
    c.resume.release();
    assert.deepEqual(await p, { outcome: want.outcome });
    assert.equal(c.writes(), want.writes);
  });
  await c.kernel.stop();
}

void test("commit boundary distinguishes rolled_back, committed, and unknown outcomes", async () => {
  await runMode("pre-commit");
  await runMode("post-commit");
  await runMode("lost-confirm");
  await runMode("lost-confirm-reject");
  await runMode("structured-reject");
  await runMode("invalid-resolve");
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
    manifest: { version: "0.1.0", id: "graph", requires: [], provides: [graph] },
    setup: (ctx) => {
      ctx.provide(graph, backend);
    },
  };
  const k = createKernel({
    plugins: [gPlugin, createGraphOperations({ resolveScope: scopeFromCtx, onAccessChange: () => () => {} })],
    grants: {
      graph: { provide: [graph] },
      "graph-operations": { read: [graph], provide: [graphOperations] },
    },
  });
  await k.start();
  return k;
}

void test("graph-operations requires onAccessChange and runs without operations", async () => {
  type Options = Parameters<typeof createGraphOperations>[0];
  const incomplete: Partial<Options> = { resolveScope: scopeFromCtx };
  assert.throws(() => createGraphOperations(incomplete as Options), /Missing onAccessChange/);
  const k = await startStandalone({
    apply: async () => Promise.resolve({ outcome: "committed" }),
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
      return Promise.resolve({ outcome: "committed" });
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
