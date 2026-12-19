import { test } from "node:test";
import assert from "node:assert/strict";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import {
  graph,
  type ApplyOutcome,
  type GraphStorage,
  type Justification,
  type Scope,
} from "../packages/contracts/graph/src/index.ts";
import { operations, type OperationContext } from "../packages/contracts/operations/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { createGraphOperations, graphOperations } from "../plugins/data/graph-operations/src/index.ts";

interface StorageHooks {
  loseNextConfirmation?: boolean;
  onBeforeCommit?: () => Promise<void>;
}

function deferred() {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

function createLock() {
  const queues = new Map<string, Promise<void>>();
  return async (id: string): Promise<() => void> => {
    const previous = queues.get(id) ?? Promise.resolve();
    let release = () => {};
    queues.set(
      id,
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    await previous;
    return release;
  };
}

const resolveScope = (c: OperationContext): Scope => ({
  graphId: c.workspaceId,
  subject: c.principal.id,
  revision: c.revision,
});

function hostFixture() {
  const s = { graphId: "a", subject: "alice", rev: "1", perms: ["graph.read", "graph.apply"], expired: false };
  const ctrl = new AbortController();
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const l of [...listeners]) l();
  };
  const subscribe = (l: () => void) => {
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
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
    onAccessChange: (l: () => void) => subscribe(l),
    setGraph: (id: string) => {
      s.graphId = id;
      notify();
    },
    setExpired: (expired: boolean) => {
      s.expired = expired;
      notify();
    },
  };
}

function createMemoryStorage(hooks: StorageHooks = {}): GraphStorage {
  const acquire = createLock();
  const rows = new Map<string, readonly Justification[]>();
  const receipts = new Map<string, Map<string, string>>();
  return {
    async transaction(scope, signal, work): Promise<ApplyOutcome> {
      const release = await acquire(scope.graphId);
      try {
        let next = rows.get(scope.graphId) ?? [];
        const saved = new Map(receipts.get(scope.graphId));
        await work({
          load: () => Promise.resolve(next),
          save: (items) => {
            next = items;
            return Promise.resolve();
          },
          receipt: (id) => Promise.resolve(saved.get(id)),
          record: (id, payload) => {
            saved.set(id, payload);
            return Promise.resolve();
          },
        });
        if (hooks.onBeforeCommit) await hooks.onBeforeCommit();
        if (signal.aborted) return { outcome: "rolled_back" };
        rows.set(scope.graphId, next);
        receipts.set(scope.graphId, saved);
        if (!hooks.loseNextConfirmation) return { outcome: "committed" };
        hooks.loseNextConfirmation = false;
        return { outcome: "unknown" };
      } finally {
        release();
      }
    },
    read(scope, signal) {
      signal.throwIfAborted();
      return Promise.resolve(rows.get(scope.graphId) ?? []);
    },
  };
}

function makeStack(f: ReturnType<typeof hostFixture>, hooks?: StorageHooks) {
  return createKernel({
    plugins: [
      createGraph(createMemoryStorage(hooks)),
      createGraphOperations({ resolveScope, onAccessChange: f.onAccessChange }),
      createOperations({
        host: f.host,
        providers: [{ token: graphOperations, owner: "graph-operations", prefix: "graph" }],
      }),
    ],
    grants: {
      "system.graph": { provide: [graph.name] },
      "graph-operations": { read: [graph.name], provide: [graphOperations.name] },
      operations: { read: [graphOperations.name], provide: [operations.name] },
    },
  });
}

const sup = (id: string, fact: string, validFrom: string) => ({ kind: "support", value: { id, fact, validFrom } });
const rev = (id: string, validFrom: string) => ({ kind: "revoke", value: { id, validFrom } });
const BAD_CALLS: Array<[string, Record<string, unknown>]> = [
  ["graph.read", { cursor: "" }],
  ["graph.read", { limit: 0 }],
  ["graph.read", { graphId: "b" }],
  ["graph.read", { asOf: "not-a-date" }],
  ["graph.apply", { requestId: "", changes: [] }],
  ["graph.apply", { requestId: "1", changes: [{ kind: "bogus", value: 1 }] }],
];

void test("graph operations enforce strict input, graph isolation, asOf history, and targeted revoke", async () => {
  const f = hostFixture();
  const kernel = makeStack(f);
  await kernel.start();
  await kernel.use(operations, async (ops) => {
    for (const [name, body] of BAD_CALLS) await assert.rejects(ops.invoke(name, body));
    const applied = await ops.invoke("graph.apply", {
      requestId: "seed-a",
      changes: [sup("j1", "fact-1", "2026-01-01T00:00:00Z"), sup("j2", "fact-2", "2026-01-01T00:00:00Z")],
    });
    assert.deepEqual(applied, { outcome: "committed" });
    await ops.invoke("graph.apply", { requestId: "revoke-j1", changes: [rev("j1", "2026-02-01T00:00:00Z")] });
    const before = (await ops.invoke("graph.read", { asOf: "2026-01-15T00:00:00Z" })) as { items: Justification[] };
    const after = (await ops.invoke("graph.read", { asOf: "2026-02-15T00:00:00Z" })) as { items: Justification[] };
    assert.deepEqual(
      before.items.map((item) => item.id),
      ["j1", "j2"],
    );
    assert.deepEqual(
      after.items.map((item) => item.id),
      ["j2"],
    );
    f.setGraph("b");
    const other = (await ops.invoke("graph.read", { asOf: "2026-01-15T00:00:00Z" })) as { items: Justification[] };
    assert.deepEqual(other.items, []);
  });
  await kernel.stop();
});

void test("graph operations handle requestId conflict and safe retry after unknown outcome", async () => {
  const f = hostFixture();
  const kernel = makeStack(f, { loseNextConfirmation: true });
  await kernel.start();
  await kernel.use(operations, async (ops) => {
    const changes = [sup("j1", "fact-1", "2026-01-01T00:00:00Z")];
    assert.deepEqual(await ops.invoke("graph.apply", { requestId: "req-1", changes }), { outcome: "unknown" });
    assert.deepEqual(await ops.invoke("graph.apply", { requestId: "req-1", changes }), { outcome: "committed" });
    const conflict = await ops.invoke("graph.apply", {
      requestId: "req-1",
      changes: [sup("j2", "other", "2026-01-01T00:00:00Z")],
    });
    assert.deepEqual(conflict, { outcome: "rolled_back" });
    const page = (await ops.invoke("graph.read", { asOf: "2026-02-01T00:00:00Z" })) as { items: Justification[] };
    assert.deepEqual(
      page.items.map((item) => item.id),
      ["j1"],
    );
  });
  await kernel.stop();
});

void test("graph operations roll back on in-flight AbortSignal and reject pre-aborted calls", async () => {
  const f = hostFixture();
  const [entered, resume] = [deferred(), deferred()];
  const kernel = makeStack(f, {
    async onBeforeCommit() {
      entered.release();
      await resume.promise;
    },
  });
  await kernel.start();
  await kernel.use(operations, async (ops) => {
    const aborted = AbortSignal.abort();
    const pre = { requestId: "pre", changes: [sup("j0", "f0", "2026-01-01T00:00:00Z")] };
    await assert.rejects(ops.invoke("graph.apply", pre, aborted));
    await assert.rejects(ops.invoke("graph.read", { asOf: "2026-01-15T00:00:00Z" }, aborted));
    const ctrl = new AbortController();
    const pending = ops.invoke(
      "graph.apply",
      { requestId: "in-flight", changes: [sup("j1", "f1", "2026-01-01T00:00:00Z")] },
      ctrl.signal,
    );
    await entered.promise;
    ctrl.abort();
    resume.release();
    assert.deepEqual(await pending, { outcome: "rolled_back" });
    const page = (await ops.invoke("graph.read", { asOf: "2026-02-01T00:00:00Z" })) as { items: Justification[] };
    assert.deepEqual(page.items, []);
    f.setExpired(true);
    assert.deepEqual(ops.list(), []);
  });
  await kernel.stop();
});
