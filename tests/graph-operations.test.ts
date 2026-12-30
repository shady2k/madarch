import { test } from "node:test";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import assert from "node:assert/strict";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";
import {
  graph,
  graphStorage,
  type ApplyOutcome,
  type GraphStorage,
  type GraphTransaction,
  type Justification,
  type Scope,
  GRAPH_EVENTS,
} from "../packages/contracts/graph/src/index.ts";
import { operations, type Operations, type OperationContext } from "../packages/contracts/operations/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { createGraphOperations, graphOperations } from "../plugins/data/graph-operations/src/index.ts";
import { mcp } from "../packages/contracts/mcp/src/index.ts";
import { createMcp } from "../plugins/interface/mcp/src/index.ts";

interface Hooks {
  loseNextConfirmation?: boolean;
  onBeforeCommit?: () => Promise<void>;
}

function deferred() {
  let release = () => {};
  const promise = new Promise<void>((r) => (release = r));
  return { promise, release };
}
function mergeMap<V>(target: Map<string, Map<string, V>>, id: string, pending: Map<string, V>): void {
  if (pending.size === 0) return;
  const inner = target.get(id) ?? new Map<string, V>();
  target.set(id, inner);
  for (const [k, v] of pending) inner.set(k, v);
}
function makeTx(
  cRows: Map<string, Justification> | undefined,
  cRecs: Map<string, string> | undefined,
  pRows: Map<string, Justification>,
  pRecs: Map<string, string>,
): GraphTransaction {
  return {
    getByIds: (ids) =>
      Promise.resolve(
        ids.flatMap((i) => {
          const e = pRows.get(i) ?? cRows?.get(i);
          return e ? [e] : [];
        }),
      ),
    upsert: (items) => {
      for (const i of items) pRows.set(i.id, i);
      return Promise.resolve();
    },
    receipt: (id) => Promise.resolve(pRecs.get(id) ?? cRecs?.get(id)),
    record: (id, payload) => {
      pRecs.set(id, payload);
      return Promise.resolve();
    },
  };
}
const resolveScope = (c: OperationContext): Scope => ({
  graphId: c.workspaceId,
  subject: c.principal.id,
  revision: c.revision,
});
function hostFixture() {
  const s = { graphId: "a", subject: "alice", rev: "1", perms: ["graph.read", "graph.apply"], expired: false };
  const [ctrl, listeners] = [new AbortController(), new Set<() => void>()];
  const notify = () => {
    for (const l of [...listeners]) l();
  };
  const subscribe = (l: () => void) => {
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  };
  const update = (patch: Partial<typeof s>) => {
    Object.assign(s, patch);
    notify();
  };
  const current = () => ({
    principal: { id: s.subject },
    workspaceId: s.graphId,
    revision: s.rev,
    permissions: s.expired ? [] : s.perms,
    opaque: { graphId: s.graphId },
    signal: ctrl.signal,
  });
  return {
    host: { current, subscribe },
    onAccessChange: subscribe,
    setGraph: (id: string) => {
      update({ graphId: id });
    },
    setExpired: (expired: boolean) => {
      update({ expired });
    },
  };
}
function createMemoryStorage(hooks: Hooks = {}): GraphStorage {
  const queues = new Map<string, Promise<void>>();
  const [rows, receipts] = [new Map<string, Map<string, Justification>>(), new Map<string, Map<string, string>>()];
  return {
    async transaction(scope, signal, work): Promise<ApplyOutcome> {
      const prev = queues.get(scope.graphId) ?? Promise.resolve();
      const next = deferred();
      queues.set(scope.graphId, next.promise);
      await prev;
      try {
        const [pRows, pRecs] = [new Map<string, Justification>(), new Map<string, string>()];
        await work(makeTx(rows.get(scope.graphId), receipts.get(scope.graphId), pRows, pRecs));
        if (hooks.onBeforeCommit) await hooks.onBeforeCommit();
        if (signal.aborted) return { outcome: "rolled_back" };
        mergeMap(rows, scope.graphId, pRows);
        mergeMap(receipts, scope.graphId, pRecs);
        if (!hooks.loseNextConfirmation) return { outcome: "committed" };
        hooks.loseNextConfirmation = false;
        return { outcome: "unknown" };
      } finally {
        next.release();
      }
    },
    read(scope, signal) {
      signal.throwIfAborted();
      return Promise.resolve([...(rows.get(scope.graphId)?.values() ?? [])]);
    },
  };
}
function makeStack(f: ReturnType<typeof hostFixture>, hooks?: Hooks) {
  const store: Plugin = {
    manifest: { version: "0.1.0", id: "graph-storage-test", requires: [], provides: [graphStorage] },
    setup: (ctx) => {
      ctx.provide(graphStorage, createMemoryStorage(hooks));
    },
  };
  return createKernel({
    plugins: [
      store,
      createGraph(),
      createMcp(),
      createGraphOperations({ resolveScope, onAccessChange: f.onAccessChange }),
      createOperations({
        validator: createContractValidator(),
        host: f.host,
        providers: [{ token: graphOperations, owner: "graph-operations", prefix: "graph" }],
      }),
    ],
    grants: {
      "graph-storage-test": { read: [], provide: [graphStorage] },
      "system.graph": { read: [graphStorage], provide: [{ ...graph, extensions: GRAPH_EVENTS }] },
      "graph-operations": { read: [graph], provide: [graphOperations] },
      operations: { read: [graphOperations], provide: [operations] },
      mcp: { read: [], provide: [mcp] },
    },
  });
}
const sup = (id: string, fact: unknown, validFrom: string) => ({ kind: "support", value: { id, fact, validFrom } });
const rev = (id: string, revokedAt: string) => ({ kind: "revoke", value: { id, revokedAt } });
const T0 = "2026-01-01T00:00:00Z";
const BAD_CALLS: Array<[string, Record<string, unknown>]> = [
  ["graph.read", { cursor: "" }],
  ["graph.read", { limit: 0 }],
  ["graph.read", { graphId: "b" }],
  ["graph.read", { asOf: "not-a-date" }],
  ["graph.apply", { requestId: "", changes: [] }],
  ["graph.apply", { requestId: "1", changes: [{ kind: "node", value: { id: "1" } }] }],
  ["graph.apply", { requestId: "1", changes: [{ kind: "edge", value: { id: "1" } }] }],
  ["graph.apply", { requestId: "1", changes: [{ kind: "support", value: { id: "j1", fact: "f1" } }] }],
  ["graph.apply", { requestId: "1", changes: [{ kind: "support", value: { id: "j1", validFrom: T0 } }] }],
  ["graph.apply", { requestId: "1", changes: [sup("j1", null, "not-a-date")] }],
  [
    "graph.apply",
    { requestId: "1", changes: [{ kind: "support", value: { id: "j1", fact: "f1", validFrom: T0, revokedAt: T0 } }] },
  ],
  ["graph.apply", { requestId: "1", changes: [{ kind: "revoke", value: { id: "j1", validFrom: T0 } }] }],
];
void test("graph operations enforce strict input, graph isolation, asOf history, and targeted revoke", async () => {
  const f = hostFixture();
  const kernel = makeStack(f);
  await kernel.start();
  await kernel.use(operations, async (ops) => {
    for (const [name, body] of BAD_CALLS) await assert.rejects(ops.invoke(name, body));
    assert.deepEqual(
      await ops.invoke("graph.apply", { requestId: "seed", changes: [sup("j1", "f1", T0), sup("j2", "f2", T0)] }),
      { outcome: "committed" },
    );
    assert.deepEqual(await ops.invoke("graph.apply", { requestId: "dup", changes: [sup("j1", "d", T0)] }), {
      outcome: "rolled_back",
    });
    await ops.invoke("graph.apply", { requestId: "rev", changes: [rev("j1", "2026-02-01T00:00:00Z")] });
    const before = (await ops.invoke("graph.read", { asOf: "2026-01-15T00:00:00Z" })) as { items: Justification[] };
    const after = (await ops.invoke("graph.read", { asOf: "2026-02-15T00:00:00Z" })) as { items: Justification[] };
    assert.deepEqual(
      before.items.map((i) => i.id),
      ["j1", "j2"],
    );
    assert.deepEqual(
      after.items.map((i) => i.id),
      ["j2"],
    );
    f.setGraph("b");
    assert.deepEqual(
      ((await ops.invoke("graph.read", { asOf: "2026-01-15T00:00:00Z" })) as { items: Justification[] }).items,
      [],
    );
  });
  await kernel.stop();
});

void test("graph operations handle canonical retry after unknown and in-flight abort rollback", async () => {
  const f = hostFixture();
  const [entered, resume] = [deferred(), deferred()];
  let blockCommit = false;
  const kernel = makeStack(f, {
    loseNextConfirmation: true,
    async onBeforeCommit() {
      if (!blockCommit) return;
      entered.release();
      await resume.promise;
    },
  });
  await kernel.start();
  await kernel.use(operations, async (ops) => {
    const first = [sup("j1", { z: 1, nested: { b: [null, false, { "custom:key": 2 }], a: 3 } }, T0)];
    const reordered = [
      {
        kind: "support",
        value: { validFrom: T0, fact: { nested: { a: 3, b: [null, false, { "custom:key": 2 }] }, z: 1 }, id: "j1" },
      },
    ];
    assert.deepEqual(await ops.invoke("graph.apply", { requestId: "r1", changes: first }), { outcome: "unknown" });
    assert.deepEqual(await ops.invoke("graph.apply", { requestId: "r1", changes: reordered }), {
      outcome: "committed",
    });
    assert.deepEqual(await ops.invoke("graph.apply", { requestId: "r1", changes: [sup("j2", "x", T0)] }), {
      outcome: "rolled_back",
    });
    blockCommit = true;
    const ctrl = new AbortController();
    const pending = ops.invoke("graph.apply", { requestId: "ab", changes: [sup("j2", "f2", T0)] }, ctrl.signal);
    await entered.promise;
    ctrl.abort();
    resume.release();
    assert.deepEqual(await pending, { outcome: "rolled_back" });
    f.setExpired(true);
    assert.deepEqual(ops.list(), []);
  });
  await kernel.stop();
});

const deepApplyInput = (depth: number, path: string) => ({
  requestId: `${path}-${String(depth)}`,
  changes: [
    sup(
      path,
      Array.from({ length: depth }).reduce<unknown>((value) => [value], "leaf"),
      T0,
    ),
  ],
});

void test("graph.apply accepts a fact at its operation-root JSON depth limit", async () => {
  const kernel = makeStack(hostFixture());
  await kernel.start();
  try {
    await kernel.use(operations, async (ops) => {
      const apply = (depth: number) => ops.invoke("graph.apply", deepApplyInput(depth, "direct"));
      await assert.rejects(() => apply(61), /Invalid input/);
      assert.deepEqual(await apply(60), { outcome: "committed" });
    });
  } finally {
    await kernel.stop();
  }
});

function mcpApplyRequest(depth: number): Request {
  return new Request("https://example.test/mcp", {
    method: "POST",
    headers: { accept: "application/json, text/event-stream", "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "operations.invoke", arguments: { name: "graph.apply", input: deepApplyInput(depth, "mcp") } },
    }),
  });
}

void test("operations.invoke preserves the graph.apply depth limit over MCP HTTP", async () => {
  const kernel = makeStack(hostFixture());
  await kernel.start();
  try {
    await kernel.use(operations, (ops) =>
      kernel.use(mcp, async ({ http }) => {
        const accepted = (await (await http.handle(mcpApplyRequest(60), ops)).json()) as {
          result: { structuredContent?: unknown };
        };
        assert.deepEqual(accepted.result.structuredContent, { outcome: "committed" });
        const rejected = (await (await http.handle(mcpApplyRequest(61), ops)).json()) as {
          result: { isError?: boolean };
        };
        assert.equal(rejected.result.isError, true);
      }),
    );
  } finally {
    await kernel.stop();
  }
});

const impactNode = (id: string, entityType: string) => sup(id, { kind: "node", value: { id, entityType } }, T0);

async function seedImpact(ops: Operations) {
  const edge = (fromId: string, toId: string, relationType: string) => {
    const id = fromId + toId;
    return sup(id, { kind: "edge", value: { id, fromId, toId, relationType } }, T0);
  };
  assert.deepEqual(
    await ops.invoke("graph.apply", {
      requestId: "impact",
      changes: [
        impactNode("a", "service"),
        impactNode("b", "module"),
        impactNode("c", "service"),
        impactNode("d", "service"),
        edge("a", "b", "uses"),
        edge("b", "c", "uses"),
        edge("d", "a", "owns"),
      ],
    }),
    { outcome: "committed" },
  );
}
type ImpactResult = {
  revision: string;
  cursor?: string;
  truncated: boolean;
  items: { id: string; depth: number; path: unknown[] }[];
};
const callImpact = (ops: Operations) => async (input: Record<string, unknown>) =>
  (await ops.invoke("graph.impact", { id: "a", ...input })) as ImpactResult;

async function checkImpactTraversal(ops: Operations) {
  const call = callImpact(ops);
  const mcpCall = await import("../plugins/interface/mcp/src/tools.ts");
  const incoming = (await mcpCall.invokeTool(
    ops,
    "madarch_impact",
    { id: "a", direction: "dependents" },
    new AbortController().signal,
  )) as ImpactResult;
  assert.deepEqual(
    incoming.items.map(({ id }) => id),
    ["d"],
  );
  assert.ok((await mcpCall.listTools(ops)).tools.some(({ name }) => name === "madarch_impact"));
  const filtered = await call({ edgeTypes: ["uses"], entityTypes: ["service"], direction: "dependencies" });
  assert.deepEqual(
    filtered.items.map(({ id, depth }) => [id, depth]),
    [["c", 2]],
  );
  assert.deepEqual((await call({ to: "c" })).items[0]?.path, [
    { from: "a", relation: "uses", to: "b", reversed: false },
    { from: "b", relation: "uses", to: "c", reversed: false },
  ]);
  assert.deepEqual((await call({ to: "c", depth: 1 })).items, []);
}
async function checkImpactPages(ops: Operations) {
  const call = callImpact(ops);
  const first = await call({ limit: 1 });
  assert.equal(first.truncated, true);
  assert.ok(first.cursor);
  const second = await call({ limit: 1, cursor: first.cursor });
  assert.equal(second.revision, first.revision);
  assert.notEqual(second.items[0]?.id, first.items[0]?.id);
  assert.ok(second.cursor);
  await ops.invoke("graph.apply", { requestId: "change", changes: [impactNode("e", "service")] });
  await assert.rejects(call({ cursor: second.cursor }));
}
void test("impact traverses visible dependencies and pages a consistent revision through MCP", async () => {
  const kernel = makeStack(hostFixture());
  await kernel.start();
  try {
    await kernel.use(operations, async (ops) => {
      await seedImpact(ops);
      await checkImpactTraversal(ops);
      await checkImpactPages(ops);
    });
  } finally {
    await kernel.stop();
  }
});
