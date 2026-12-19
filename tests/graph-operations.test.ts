import { test } from "node:test";
import assert from "node:assert/strict";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { graph, type Change, type Graph, type Query, type Scope } from "../packages/contracts/graph/src/index.ts";
import { operations, type OperationContext } from "../packages/contracts/operations/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createGraphOperations, graphOperations } from "../plugins/data/graph-operations/src/index.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";

interface Filter {
  readonly workspaceId?: string;
  readonly principalId?: string;
}
interface GraphState {
  nodes: Map<string, unknown>;
  edges: Array<{ from: string; to: string; label: string }>;
}
function makeNotifier() {
  const listeners = new Set<(c?: Filter) => void>();
  const notify = (c?: Filter) => {
    for (const l of [...listeners]) l(c);
  };
  const subscribe = (l: (c?: Filter) => void) => {
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  };
  return { notify, subscribe };
}
function mapChange(subscribe: ReturnType<typeof makeNotifier>["subscribe"]) {
  return (l: (c?: { graphId?: string; subject?: string }) => void) =>
    subscribe((f) => {
      const ws = f?.workspaceId ? { graphId: f.workspaceId } : {};
      const sub = f?.principalId ? { subject: f.principalId } : {};
      l(f ? { ...ws, ...sub } : undefined);
    });
}
function hostFixture() {
  const s = { graphId: "a", subject: "alice", rev: "1", perms: ["graph.read", "graph.apply"], expired: false };
  const ctrl = new AbortController();
  const { notify, subscribe } = makeNotifier();
  const current = () => ({
    principal: { id: s.subject },
    workspaceId: s.graphId,
    revision: s.rev,
    permissions: s.expired ? [] : s.perms,
    opaque: { graphId: s.graphId },
    signal: ctrl.signal,
  });
  const onAccessChange = mapChange(subscribe);
  const resolveScope = (c: OperationContext): Scope => ({
    graphId: c.workspaceId,
    subject: c.principal.id,
    revision: c.revision,
  });
  const setGraph = (id: string) => {
    s.graphId = id;
    notify();
  };
  const revoke = (ws = s.graphId, user = s.subject) => {
    if (ws === s.graphId && user === s.subject) s.perms = [];
    notify({ workspaceId: ws, principalId: user });
  };
  const expire = () => {
    s.expired = true;
    notify({ workspaceId: s.graphId, principalId: s.subject });
  };
  const restore = () => {
    s.expired = false;
    s.perms = ["graph.read", "graph.apply"];
    notify({ workspaceId: s.graphId, principalId: s.subject });
  };
  return { host: { current, subscribe }, onAccessChange, resolveScope, setGraph, revoke, expire, restore };
}
function record(store: Map<string, GraphState>, id: string): GraphState {
  const existing = store.get(id) ?? { nodes: new Map(), edges: [] };
  store.set(id, existing);
  return existing;
}
function applyChanges(state: GraphState, changes: readonly Change[]): void {
  for (const c of changes) {
    if (c.kind === "node") state.nodes.set((c.value as { id: string }).id, c.value);
    else if (c.kind === "edge") state.edges.push(c.value as { from: string; to: string; label: string });
  }
}
function cursorOffset(cursors: Map<string, string>, key: string, cursor?: string): number {
  if (!cursor) return 0;
  const raw = cursors.get(cursor);
  if (!raw?.startsWith(`${key}:`)) throw new Error("Invalid cursor");
  const start = Number(raw.slice(key.length + 1));
  if (Number.isNaN(start)) throw new Error("Invalid cursor");
  return start;
}
function readPage(graphs: Map<string, GraphState>, cursors: Map<string, string>, scope: Scope, query: Query) {
  const g = record(graphs, scope.graphId);
  const paths = g.edges.map((e) => ({ path: `${e.from}->${e.to}:${e.label}`, count: g.edges.length }));
  const items = [...[...g.nodes.values()].map((node) => ({ node, count: g.nodes.size })), ...paths];
  const key = `${scope.graphId}|${scope.subject}|${scope.revision}`;
  const start = cursorOffset(cursors, key, query.cursor);
  const slice = items.slice(start, start + (query.limit ?? 2));
  const next = start + slice.length;
  const cursor = next < items.length ? `raw-${crypto.randomUUID()}` : undefined;
  if (cursor) cursors.set(cursor, `${key}:${String(next)}`);
  return { items: slice, ...(cursor ? { cursor } : {}) };
}
function makeStack(f: ReturnType<typeof hostFixture>) {
  const graphs = new Map<string, GraphState>();
  const cursors = new Map<string, string>();
  const received: Array<string | undefined> = [];
  const backend: Graph = {
    apply: async (scope, _r, changes, signal) => {
      signal.throwIfAborted();
      applyChanges(record(graphs, scope.graphId), changes);
      return Promise.resolve({ outcome: "committed" as const });
    },
    read: async (scope, query, signal) => {
      signal.throwIfAborted();
      received.push(query.cursor);
      return Promise.resolve(readPage(graphs, cursors, scope, query));
    },
  };
  const gPlugin: Plugin = {
    manifest: { id: "graph", requires: [], provides: [graph.name] },
    setup: (ctx) => {
      ctx.provide(graph, backend);
    },
  };
  const gOps = createGraphOperations({ resolveScope: f.resolveScope, onAccessChange: f.onAccessChange, maxCursors: 2 });
  const ops = createOperations({
    host: f.host,
    providers: [{ token: graphOperations, owner: "graph-operations", prefix: "graph" }],
  });
  const kernel = createKernel({
    plugins: [gPlugin, gOps, ops],
    grants: {
      graph: { provide: [graph.name] },
      "graph-operations": { read: [graph.name], provide: [graphOperations.name] },
      operations: { read: [graphOperations.name], provide: [operations.name] },
    },
  });
  return { kernel, backend, graphs, cursors, received };
}

const BAD_CALLS: Array<[string, Record<string, unknown>]> = [
  ["graph.read", { cursor: "" }],
  ["graph.read", { limit: 0 }],
  ["graph.read", { limit: 1.5 }],
  ["graph.read", { graphId: "b" }],
  ["graph.apply", { requestId: "", changes: [] }],
  [
    "graph.apply",
    {
      requestId: "1",
      changes: [
        { kind: "", value: 1 },
        { kind: "bogus", value: 1 },
      ],
    },
  ],
  ["graph.apply", { requestId: "1", changes: [{ kind: "node" }] }],
];
const n = (id: string, label: string) => ({ kind: "node", value: { id, label } });
const seed = (l: string) => ({
  requestId: l,
  changes: [n("1", l), n("2", l), { kind: "edge", value: { from: "1", to: "2", label: l } }],
});

void test("validates strict input and isolates graphs, edges, paths, counters, and cursors", async () => {
  const f = hostFixture();
  const s = makeStack(f);
  await s.kernel.start();
  await s.kernel.use(operations, async (ops) => {
    for (const [name, body] of BAD_CALLS) await assert.rejects(ops.invoke(name, body));
    assert.equal(s.received.length, 0);
    await ops.invoke("graph.apply", seed("a"));
    const p1 = (await ops.invoke("graph.read", { limit: 2 })) as { cursor: string };
    const issued = [...s.cursors.keys()].at(-1);
    const p2 = (await ops.invoke("graph.read", { cursor: p1.cursor, limit: 2 })) as {
      items: Array<{ path: string; count: number }>;
    };
    assert.equal(s.received.at(-1), issued);
    assert.deepEqual(p2.items[0], { path: "1->2:a", count: 1 });
    const afterP2 = s.received.length;
    await assert.rejects(ops.invoke("graph.read", { cursor: p1.cursor }));
    await assert.rejects(ops.invoke("graph.read", { cursor: `${p1.cursor}x` }));
    assert.equal(s.received.length, afterP2);
    const pa = (await ops.invoke("graph.read", { limit: 1 })) as { cursor: string };
    const afterPa = s.received.length;
    f.setGraph("b");
    await ops.invoke("graph.apply", seed("b"));
    await assert.rejects(ops.invoke("graph.read", { cursor: pa.cursor }));
    assert.equal(s.received.length, afterPa);
    assert.deepEqual(s.graphs.get("a")?.nodes.get("1"), { id: "1", label: "a" });
    assert.deepEqual(s.graphs.get("b")?.nodes.get("1"), { id: "1", label: "b" });
  });
  await s.kernel.stop();
});

void test("expiry permanently invalidates cursors and scoped revoke spares other graph", async () => {
  const f = hostFixture();
  const s = makeStack(f);
  await s.kernel.start();
  await s.kernel.use(operations, async (ops) => {
    await ops.invoke("graph.apply", seed("a"));
    const old = (await ops.invoke("graph.read", { limit: 1 })) as { cursor: string };
    f.revoke("b", "bob");
    const okNext = (await ops.invoke("graph.read", { cursor: old.cursor, limit: 1 })) as {
      items: Array<{ node: { id: string } }>;
    };
    assert.equal(okNext.items[0]?.node.id, "2");
    const expiring = (await ops.invoke("graph.read", { limit: 1 })) as { cursor: string };
    f.expire();
    assert.deepEqual(ops.list(), []);
    f.restore();
    await assert.rejects(ops.invoke("graph.read", { cursor: expiring.cursor }));
    const fresh = (await ops.invoke("graph.read", { limit: 1 })) as { cursor: string };
    assert.ok(fresh.cursor);
  });
  await s.kernel.stop();
});
