import {
  graphBatchResult,
  graphOperation,
  graphOperationsClient,
  type ImpactInput,
  type WriteInput,
} from "../packages/contracts/graph/src/operations.ts";
import { buildRunAuthority } from "../apps/madarch/src/automation.ts";
import { prepareProposedStatement } from "../plugins/entity/statement/src/intake.ts";
import { test } from "node:test";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import assert from "node:assert/strict";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";
import {
  decodeGraphReadRow,
  graph,
  graphStorage,
  type ApplyOutcome,
  type GraphRow,
  type GraphStorage,
  type GraphTransaction,
  type GraphValue,
  type Justification,
  type Scope,
  GRAPH_EVENTS,
} from "../packages/contracts/graph/src/index.ts";
import {
  operations,
  operationWriteTransaction,
  scopedOperations,
  type Operations,
  type OperationContext,
  type ScopedOperations,
} from "../packages/contracts/operations/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { createGraphOperations, graphOperations } from "../plugins/data/graph-operations/src/index.ts";
import { resolveEvidenceInput } from "../plugins/data/graph-operations/src/evidence-references.ts";
import { mcp } from "../packages/contracts/mcp/src/index.ts";
import { createMcp } from "../plugins/interface/mcp/src/index.ts";

import { createEntityRequirement, entityRequirement } from "../plugins/entity/requirement/src/index.ts";
import { createEntityQuote, entityQuote } from "../plugins/entity/quote/src/index.ts";
import { createEntityStatement, entityStatement } from "../plugins/entity/statement/src/index.ts";
import { entityReferencePolicy } from "../apps/madarch/src/entities.ts";
import { entityExtensions } from "../packages/entity-runtime/src/index.ts";
import { runCli } from "../plugins/interface/cli/src/index.ts";
import { invokeTool } from "../plugins/interface/mcp/src/tools.ts";
import type { OperationReceipt } from "../packages/contracts/operation-receipt/src/index.ts";

interface Hooks {
  loseNextConfirmation?: boolean;
  onFields?: (fields: readonly string[]) => void;
  onRead?: (ids?: readonly string[]) => void;
  observe?: GraphStorage["observe"];
  onEdges?: (id: string | readonly string[]) => void;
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
    read: () => Promise.resolve([...new Map([...(cRows ?? []), ...pRows]).values()]),
    liveEdges: (id) =>
      Promise.resolve(
        [...new Map([...(cRows ?? []), ...pRows]).values()].filter(({ fact, revokedAt }) => {
          const row = fact as { kind?: string; value?: { fromId?: string; toId?: string } };
          return !revokedAt && row.kind === "edge" && (row.value?.fromId === id || row.value?.toId === id);
        }),
      ),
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
    via: "web" as const,
    signal: ctrl.signal,
  });
  return {
    host: { current, subscribe },
    onAccessChange: subscribe,
    setPermissions: (perms: string[]) => {
      update({ perms });
    },
    setGraph: (id: string) => {
      update({ graphId: id });
    },
    setExpired: (expired: boolean) => {
      update({ expired });
    },
  };
}
function fixtureNodeReader(
  rows: Map<string, Map<string, Justification>>,
  hooks: Hooks,
): NonNullable<GraphStorage["readNodes"]> {
  return (scope, type, signal, fields) => {
    signal.throwIfAborted();
    hooks.onFields?.(fields?.map(({ field }) => field) ?? []);
    return Promise.resolve(
      [...(rows.get(scope.graphId)?.values() ?? [])].filter(({ fact }) => {
        const node = decodeGraphReadRow(fact)?.fact;
        return (
          node?.kind === "node" &&
          (type === undefined || type === node.value.entityType) &&
          (fields ?? []).every(({ field, value: expected }) => node.value[field] === expected)
        );
      }),
    );
  };
}
function fixtureEdgeReader(
  rows: Map<string, Map<string, Justification>>,
  hooks: Hooks,
): NonNullable<GraphStorage["readEdges"]> {
  return (scope, id) => {
    hooks.onEdges?.(id);
    const ids = new Set(typeof id === "string" ? [id] : id);
    return Promise.resolve(
      [...(rows.get(scope.graphId)?.values() ?? [])].filter(({ fact }) => {
        const edge = fact as { kind: string; value: { fromId?: string; toId?: string } };
        return edge.kind === "edge" && (ids.has(edge.value.fromId ?? "") || ids.has(edge.value.toId ?? ""));
      }),
    );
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
    getByIds(scope, ids) {
      hooks.onRead?.(ids);
      return Promise.resolve(ids.map((id) => rows.get(scope.graphId)?.get(id)).filter((row) => row !== undefined));
    },
    readNodes: fixtureNodeReader(rows, hooks),
    readEdges: fixtureEdgeReader(rows, hooks),
    read(scope, signal) {
      hooks.onRead?.();
      signal.throwIfAborted();
      return Promise.resolve([...(rows.get(scope.graphId)?.values() ?? [])]);
    },
  };
}
const pilotEntities = [
  ["requirement", entityRequirement, createEntityRequirement],
  ["quote", entityQuote, createEntityQuote],
  ["statement", entityStatement, createEntityStatement],
] as const;
function writeFixture(resolveScope: (context: OperationContext) => Scope, audit?: OperationReceipt[]) {
  const entries = audit ? pilotEntities : [];
  const plugins = entries.map(([, , create]) => create({ resolveScope }));
  return {
    plugins,
    tokens: entries.map(([, token]) => token),
    providers: entries.map(([prefix, token]) => ({ token, owner: prefix, prefix })),
    grants: Object.fromEntries(
      plugins.map(({ manifest }) => [manifest.id, { read: [graph], provide: manifest.provides }]),
    ),
    ...(audit && {
      onReceipt: {
        append(receipt: OperationReceipt) {
          audit.push(receipt);
        },
      },
    }),
  };
}
function testStorage(hooks?: Hooks): Plugin {
  return {
    manifest: { version: "0.1.0", id: "graph-storage-test", requires: [], provides: [graphStorage] },
    setup(ctx) {
      ctx.provide(graphStorage, {
        ...createMemoryStorage(hooks),
        ...(hooks?.observe ? { observe: hooks.observe } : {}),
      });
    },
  };
}
function makeStack(f: ReturnType<typeof hostFixture>, hooks?: Hooks, pilot?: OperationReceipt[]) {
  const scopeFor = (context: OperationContext) => ({
    ...resolveScope(context),
    ...(context.audit && { audit: context.audit }),
  });
  const write = writeFixture(scopeFor, pilot);
  const ops = createOperations({
    validator: createContractValidator(),
    host: f.host,
    providers: [{ token: graphOperations, owner: "graph-operations", prefix: "graph" }, ...write.providers],
    ...(write.onReceipt && { onReceipt: write.onReceipt, ruleHost: () => f.host }),
  });
  return createKernel({
    inspectExtensions: ({ name }) => (name.startsWith("entity.") ? entityExtensions : undefined),
    plugins: [
      testStorage(hooks),
      createGraph(undefined, pilot ? entityReferencePolicy : undefined),
      createMcp(),
      createGraphOperations({ resolveScope: scopeFor, onAccessChange: f.onAccessChange, atomicWrites: !!pilot }),
      ...write.plugins,
      ops,
    ],
    grants: {
      "graph-storage-test": { read: [], provide: [graphStorage] },
      "system.graph": { read: [graphStorage], provide: [{ ...graph, extensions: GRAPH_EVENTS }] },
      "graph-operations": { read: [graph], provide: [graphOperations, ...(pilot ? [operationWriteTransaction] : [])] },
      ...write.grants,
      operations: {
        read: [graphOperations, ...write.tokens],
        provide: [operations, ...(pilot ? [scopedOperations] : [])],
      },
      mcp: { read: [], provide: [mcp] },
    },
  });
}
const sup = (id: string, fact: GraphValue, validFrom: string) => ({
  kind: "support" as const,
  value: { id, fact, validFrom },
});
const rev = (id: string, revokedAt: string) => ({ kind: "revoke" as const, value: { id, revokedAt } });
const T0 = "2026-01-01T00:00:00Z";
const BAD_CALLS: Array<[string, GraphRow]> = [
  [graphOperation.read.name, { cursor: "" }],
  [graphOperation.read.name, { limit: 0 }],
  [graphOperation.read.name, { graphId: "b" }],
  [graphOperation.read.name, { asOf: "not-a-date" }],
  [graphOperation.apply.name, { requestId: "", changes: [] }],
  [graphOperation.apply.name, { requestId: "1", changes: [{ kind: "node", value: { id: "1" } }] }],
  [graphOperation.apply.name, { requestId: "1", changes: [{ kind: "edge", value: { id: "1" } }] }],
  [graphOperation.apply.name, { requestId: "1", changes: [{ kind: "support", value: { id: "j1", fact: "f1" } }] }],
  [graphOperation.apply.name, { requestId: "1", changes: [{ kind: "support", value: { id: "j1", validFrom: T0 } }] }],
  [graphOperation.apply.name, { requestId: "1", changes: [sup("j1", null, "not-a-date")] }],
  [
    graphOperation.apply.name,
    { requestId: "1", changes: [{ kind: "support", value: { id: "j1", fact: "f1", validFrom: T0, revokedAt: T0 } }] },
  ],
  [graphOperation.apply.name, { requestId: "1", changes: [{ kind: "revoke", value: { id: "j1", validFrom: T0 } }] }],
];
void test("graph operations enforce strict input, graph isolation, asOf history, and targeted revoke", async () => {
  const f = hostFixture();
  const kernel = makeStack(f);
  await kernel.start();
  await kernel.use(operations, async (ops) => {
    for (const [name, body] of BAD_CALLS) await assert.rejects(ops.invoke(name, body));
    assert.deepEqual(
      await graphOperation.apply.call(ops, { requestId: "seed", changes: [sup("j1", "f1", T0), sup("j2", "f2", T0)] }),
      { outcome: "committed" },
    );
    assert.deepEqual(await graphOperation.apply.call(ops, { requestId: "dup", changes: [sup("j1", "d", T0)] }), {
      outcome: "rolled_back",
    });
    await graphOperation.apply.call(ops, { requestId: "rev", changes: [rev("j1", "2026-02-01T00:00:00Z")] });
    const client = graphOperationsClient(ops);
    const asOf = "2026-01-15T00:00:00Z";
    const before = await client.read({ asOf });
    const after = await client.read({ asOf: "2026-02-15T00:00:00Z" });
    const j1 = { ...sup("j1", "f1", T0).value, revokedAt: "2026-02-01T00:00:00Z" };
    const j2 = sup("j2", "f2", T0).value;
    assert.deepEqual(before.items, [j1, j2]);
    assert.deepEqual(after.items, [j2]);
    const first = await client.read({ asOf, limit: 1 });
    assert.deepEqual(first.items, [j1]);
    assert.ok(first.cursor);
    assert.deepEqual((await client.read({ asOf, cursor: first.cursor })).items, [j2]);
    const { cursor } = await client.read({ asOf, limit: 1 });
    assert.ok(cursor);
    f.setGraph("b");
    assert.deepEqual((await client.read({ asOf })).items, []);
    await assert.rejects(client.read({ asOf, cursor }));
  });
  await kernel.stop();
});

void test("graph read handler rejects a date without a time before storage access", async () => {
  const kernel = makeStack(hostFixture(), {
    onRead: () => assert.fail("Invalid date reached graph storage"),
  });
  await kernel.start();
  try {
    await kernel.use(graphOperations, async ({ operations: specs }) => {
      const read = specs.find((op) => op.name === graphOperation.read.name);
      assert.ok(read);
      const context = {
        principal: { id: "alice" },
        workspaceId: "a",
        revision: "1",
        signal: new AbortController().signal,
      };
      await assert.rejects(read.handler({ asOf: "2026-01-15" }, context), /invalid_format/);
    });
  } finally {
    await kernel.stop();
  }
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
        kind: "support" as const,
        value: { validFrom: T0, fact: { nested: { a: 3, b: [null, false, { "custom:key": 2 }] }, z: 1 }, id: "j1" },
      },
    ];
    assert.deepEqual(await graphOperation.apply.call(ops, { requestId: "r1", changes: first }), { outcome: "unknown" });
    assert.deepEqual(await graphOperation.apply.call(ops, { requestId: "r1", changes: reordered }), {
      outcome: "committed",
    });
    assert.deepEqual(await graphOperation.apply.call(ops, { requestId: "r1", changes: [sup("j2", "x", T0)] }), {
      outcome: "rolled_back",
    });
    blockCommit = true;
    const ctrl = new AbortController();
    const pending = graphOperation.apply.call(ops, { requestId: "ab", changes: [sup("j2", "f2", T0)] }, ctrl.signal);
    await entered.promise;
    ctrl.abort();
    resume.release();
    assert.deepEqual(await pending, { outcome: "rolled_back" });
    f.setExpired(true);
    assert.deepEqual(ops.list(), []);
  });
  await kernel.stop();
});

void test("graph apply exposes only a valid own storage error outcome", async () => {
  let failure: Error;
  const kernel = makeStack(hostFixture(), {
    onBeforeCommit: () => Promise.reject(failure),
  });
  await kernel.start();
  try {
    await kernel.use(operations, async (ops) => {
      const valid = Object.assign(new Error("private storage error"), { outcome: "rolled_back" });
      const invalid = Object.assign(new Error("private storage error"), { outcome: "not-an-outcome" });
      class InheritedOutcome extends Error {
        get outcome() {
          return "rolled_back";
        }
      }
      const cases = [
        [valid, "rolled_back"],
        [invalid, "unknown"],
        [new InheritedOutcome(), "unknown"],
      ] as const;
      for (const [index, [error, outcome]] of cases.entries()) {
        failure = error;
        const requestId = `storage-error-${String(index)}`;
        const changes = [sup(requestId, "fact", T0)];
        assert.deepEqual(await graphOperation.apply.call(ops, { requestId, changes }), { outcome });
      }
    });
  } finally {
    await kernel.stop();
  }
});

const deepApplyInput = (depth: number, path: string) => ({
  requestId: `${path}-${String(depth)}`,
  changes: [
    sup(
      path,
      Array.from({ length: depth }).reduce<GraphValue>((value) => [value], "leaf"),
      T0,
    ),
  ],
});

void test("graph apply handler rejects missing facts instead of returning a settlement", async () => {
  const kernel = makeStack(hostFixture());
  await kernel.start();
  try {
    await kernel.use(graphOperations, async ({ operations: specs }) => {
      const apply = specs.find((op) => op.name === graphOperation.apply.name);
      assert.ok(apply);
      const context = {
        principal: { id: "alice" },
        workspaceId: "a",
        revision: "1",
        signal: new AbortController().signal,
      };
      const input = { requestId: "missing-fact", changes: [{ kind: "support", value: { id: "j1", validFrom: T0 } }] };
      await assert.rejects(apply.handler(input, context), /fact/);
    });
  } finally {
    await kernel.stop();
  }
});

void test("graph write handler rejects an empty batch instead of settling it", async () => {
  const kernel = makeStack(hostFixture(), undefined, []);
  await kernel.start();
  try {
    await kernel.use(graphOperations, async ({ operations: specs }) => {
      const write = specs.find(({ name }) => name === graphOperation.write.name);
      assert.ok(write);
      const context: OperationContext = {
        principal: { id: "alice" },
        workspaceId: "a",
        revision: "1",
        signal: new AbortController().signal,
      };
      await assert.rejects(write.handler({ key: "empty", dryRun: true, writes: [] }, context), /writes/);
    });
  } finally {
    await kernel.stop();
  }
});

void test("graph write rejects malformed resolved update targets before invoking the primitive", async () => {
  const kernel = makeStack(hostFixture(), undefined, []);
  let writes = 0;
  await kernel.start();
  try {
    await kernel.use(graphOperations, async ({ operations: specs }) => {
      const write = specs.find(({ name }) => name === graphOperation.write.name);
      assert.ok(write);
      const context: OperationContext = {
        principal: { id: "alice" },
        workspaceId: "a",
        revision: "1",
        signal: new AbortController().signal,
        resolveEntityWrite: () => ({
          parse: () => ({ id: 42, patch: {} }),
          write: () => {
            writes += 1;
            return Promise.resolve({ outcome: "committed", value: { entity: { id: "adr-1", version: 2 } } });
          },
        }),
      };
      const client = graphOperationsClient({ invoke: (_name, input) => write.handler(input, context) });
      const result = await client.write({
        key: "malformed-update-target",
        writes: [{ type: "adr", action: "update", input: { id: "adr-1", expectedVersion: 1, patch: {} } }],
      });
      assert.equal(problemCode(result), "invalid_input");
      assert.equal(writes, 0);
    });
  } finally {
    await kernel.stop();
  }
});

void test("graph.apply accepts a fact at its operation-root JSON depth limit", async () => {
  const kernel = makeStack(hostFixture());
  await kernel.start();
  try {
    await kernel.use(operations, async (ops) => {
      const apply = (depth: number) => graphOperationsClient(ops).apply(deepApplyInput(depth, "direct"));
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
          result: { structuredContent?: GraphRow };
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

const adrNineSeed = [
  {
    kind: "support" as const,
    value: {
      id: "sup-adr-9",
      validFrom: T0,
      fact: {
        kind: "node",
        value: {
          id: "adr-0009",
          entityType: "adr",
          identifier: "ADR-0009",
          title: "Storage",
          description: "Storage decision",
          version: 1,
        },
      },
    },
  },
];

void test("graph.search returns identifier as key and graph.show/text resolve it (adr)", async () => {
  const kernel = makeStack(hostFixture());
  await kernel.start();
  try {
    await kernel.use(operations, async (ops) => {
      assert.deepEqual(await graphOperation.apply.call(ops, { requestId: "seed-adr-9", changes: adrNineSeed }), {
        outcome: "committed",
      });
      const client = graphOperationsClient(ops);
      const res = await client.search({ type: "adr" });
      assert.deepEqual(
        res.items.map((item) => ({ id: item.id, key: item.key })),
        [{ id: "adr-0009", key: "ADR-0009" }],
      );
      const shown = await client.show({ id: "ADR-0009" });
      assert.equal(shown.status, "found");
      assert.deepEqual({ id: shown.id, key: shown.key }, { id: "adr-0009", key: "ADR-0009" });
      const text = await client.text({ id: "ADR-0009" });
      assert.equal(text.status, "found");
      assert.deepEqual(
        { status: text.status, id: text.id, field: text.field, text: text.text },
        { status: "found", id: "adr-0009", field: "description", text: "Storage decision" },
      );
    });
  } finally {
    await kernel.stop();
  }
});

void test("graph.text resolves ID and identifier without reading the full graph", async () => {
  const reads: (readonly string[] | undefined)[] = [];
  const fields: (readonly string[])[] = [];
  const kernel = makeStack(hostFixture(), {
    onRead: (ids) => void reads.push(ids),
    onFields: (names) => void fields.push(names),
  });
  await kernel.start();
  try {
    await kernel.use(operations, async (ops) => {
      await graphOperation.apply.call(ops, {
        requestId: "seed-text-target",
        changes: adrNineSeed,
      });
      reads.length = 0;
      const client = graphOperationsClient(ops);
      await assert.rejects(client.text({ id: "ADR-0009", lineStart: 2, lineEnd: 1 }), /Invalid input/i);
      assert.deepEqual(reads, []);
      for (const id of ["adr-0009", "ADR-0009"]) {
        const result = await client.text({ id });
        assert.equal(result.status, "found");
        assert.equal(result.text, "Storage decision");
      }
      assert.deepEqual(reads, [["node:adr-0009"], ["node:ADR-0009"]]);
      assert.deepEqual(fields, [["id"], ["id"], ["key"], ["identifier"]]);
    });
  } finally {
    await kernel.stop();
  }
});

void test("summary-only graph.show reads the canonical node without a graph snapshot", async () => {
  const reads: (readonly string[] | undefined)[] = [];
  const kernel = makeStack(hostFixture(), { onRead: (ids) => void reads.push(ids) });
  await kernel.start();
  try {
    await kernel.use(operations, async (ops) => {
      await graphOperation.apply.call(ops, {
        requestId: "seed-target",
        changes: adrNineSeed.map((change) => ({ ...change, value: { ...change.value, id: "node:adr-0009" } })),
      });
      reads.length = 0;
      assert.deepEqual(await graphOperationsClient(ops).show({ id: "adr-0009", include: [] }), {
        status: "found",
        id: "adr-0009",
        type: "adr",
        key: "ADR-0009",
        title: "Storage",
        freshness: { verifiedAt: null, commitSha: null },
      });
      assert.deepEqual(reads, [["node:adr-0009"]]);
      reads.length = 0;
      const alias = await graphOperationsClient(ops).show({ id: "ADR-0009", include: [] });
      assert.equal(alias.status, "found");
      assert.deepEqual(reads, [["node:ADR-0009"]]);
    });
  } finally {
    await kernel.stop();
  }
});

const batchSeedIds = ["first", "second", "oversized"];
const batchSeedChanges = batchSeedIds.map((id, index) => ({
  kind: "support" as const,
  value: {
    id: `node:${id}`,
    validFrom: T0,
    fact: { kind: "node", value: { id, fields: { text: "я".repeat(index === 2 ? 40_000 : 20_000) } } },
  },
}));

void test("graph.batch_get preserves order and bounds UTF-8 response bytes across projected cards", async () => {
  const kernel = makeStack(hostFixture());
  await kernel.start();
  try {
    await kernel.use(operations, async (ops) => {
      const changes = batchSeedChanges;
      assert.deepEqual(await graphOperation.apply.call(ops, { requestId: "batch-seed", changes }), {
        outcome: "committed",
      });
      const input = { ids: ["missing", ...batchSeedIds], fields: ["text"] };
      const client = graphOperationsClient(ops);
      const result = await client.batch(input);
      assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 64 * 1024);
      assert.equal(result.hasMore, true);
      assert.equal(result.processed, 2);
      assert.equal(result.total, 4);
      assert.deepEqual(
        result.items.map((item) => (item.status === "too_large" ? undefined : item.id)),
        ["missing", "first"],
      );
      assert.equal(result.items[0]?.node, null);
      const next = await client.batch({ ...input, ids: input.ids.slice(result.processed) });
      assert.equal(next.hasMore, true);
      assert.deepEqual(
        next.items.map((item) => (item.status === "too_large" ? undefined : item.id)),
        ["second"],
      );
      const oversized = await client.batch({ ...input, ids: ["oversized"] });
      assert.equal(oversized.hasMore, false);
      assert.equal(oversized.processed, 1);
      assert.deepEqual(oversized.items, [{ status: "too_large", node: null }]);
      await assert.rejects(() => client.batch({ ids: Array<string>(101).fill("first") }), /Invalid input/);
    });
  } finally {
    await kernel.stop();
  }
});

void test("graph batch cards budget includes freshness metadata", async () => {
  const kernel = makeStack(hostFixture());
  await kernel.start();
  try {
    const id = "boundary";
    const fact = { kind: "node", value: { id, fields: { text: "x".repeat(65_330) } } };
    await kernel.use(graphStorage, async (storage) => {
      const scope = { graphId: "a", subject: "alice", revision: "1" };
      const seeded = await storage.transaction(scope, new AbortController().signal, (tx) =>
        tx.upsert([sup(`node:${id}`, fact, T0).value]),
      );
      assert.equal(seeded.outcome, "committed");
    });
    await kernel.use(operations, async (ops) => {
      const raw = await ops.invoke(graphOperation.batch.name, { ids: [id], fields: ["text"] });
      assert.ok(Buffer.byteLength(JSON.stringify(raw)) <= 64 * 1024);
      assert.deepEqual(graphBatchResult.parse(raw).items, [{ status: "too_large", node: null }]);
    });
  } finally {
    await kernel.stop();
  }
});

void test("graph.nodes returns every requested node beyond the default storage page", async () => {
  const kernel = makeStack(hostFixture());
  const ids = Array.from({ length: 101 }, (_, index) => `summary-${String(index).padStart(3, "0")}`);
  await kernel.start();
  try {
    await kernel.use(graphStorage, async (storage) => {
      const scope = { graphId: "a", subject: "alice", revision: "1" };
      const rows = ids.map((id) => sup(`node:${id}`, { kind: "node", value: { id, entityType: "adr" } }, T0).value);
      const seeded = await storage.transaction(scope, new AbortController().signal, (tx) => tx.upsert(rows));
      assert.equal(seeded.outcome, "committed");
    });
    await kernel.use(operations, async (ops) => {
      const client = graphOperationsClient(ops);
      const result = await client.nodes({ ids });
      assert.deepEqual(Object.keys(result).sort(), ids);
      const last = ids.at(-1);
      assert.ok(last);
      assert.deepEqual(result[last], { id: last, entityType: "adr", title: last });
      assert.deepEqual(await client.nodes({ ids: [last, "missing", last] }), { [last]: result[last] });
      assert.deepEqual(await client.nodes({ ids: [] }), {});
      await assert.rejects(client.nodes({ ids: Array<string>(201).fill(last) }), /Invalid input/);
    });
  } finally {
    await kernel.stop();
  }
});

void test("graph.counts registry accepts names without a .list suffix", async () => {
  const kernel = makeStack(hostFixture());
  await kernel.start();
  try {
    await kernel.use(operations, async (ops) => {
      assert.deepEqual(await graphOperationsClient(ops).counts({ collections: ["reports.browse"] }), {});
    });
  } finally {
    await kernel.stop();
  }
});

const reportsCollection = {
  name: "reports.browse",
  owner: "reports",
  description: "Reports",
  entityType: "adr",
  collection: { space: "test", label: "Reports", columns: [] },
};

void test("graph.counts uses the collection type declared in operation metadata", async () => {
  const kernel = makeStack(hostFixture());
  await kernel.start();
  try {
    await kernel.use(graphStorage, async (storage) => {
      const scope = { graphId: "a", subject: "alice", revision: "1" };
      const seeded = await storage.transaction(scope, new AbortController().signal, (tx) =>
        tx.upsert(adrNineSeed.map(({ value }) => value)),
      );
      assert.equal(seeded.outcome, "committed");
    });
    await kernel.use(graphOperations, async ({ operations: specs }) => {
      const counts = specs.find((op) => op.name === graphOperation.counts.name);
      assert.ok(counts);
      const context: OperationContext = {
        principal: { id: "alice" },
        workspaceId: "a",
        revision: "1",
        signal: new AbortController().signal,
        describeWorkspaceReads: (names) => (names?.includes(reportsCollection.name) ? [reportsCollection] : []),
      };
      const client = graphOperationsClient({ invoke: (_name, input) => counts.handler(input, context) });
      await assert.rejects(client.counts({ collections: [""] }), /collections/);
      const result = await client.counts({
        collections: [reportsCollection.name, "hidden.list", reportsCollection.name],
      });
      assert.deepEqual(result, { [reportsCollection.name]: 1 });
    });
  } finally {
    await kernel.stop();
  }
});

void test("graph.schema paginates across GRAPH_DEFAULT_LIMIT and GRAPH_MAX_LIMIT snapshots", async () => {
  const kernel = makeStack(hostFixture());
  await kernel.start();
  try {
    await kernel.use(operations, async (ops) => {
      const total = 520;
      const changes = Array.from({ length: total }, (_, i) => ({
        kind: "support" as const,
        value: {
          id: `node:adr-${String(i)}`,
          validFrom: T0,
          fact: { kind: "node", value: { id: `adr-${String(i)}`, entityType: "adr", title: `ADR ${String(i)}` } },
        },
      }));
      assert.deepEqual(await graphOperation.apply.call(ops, { requestId: "seed-many", changes }), {
        outcome: "committed",
      });
      const schema = await graphOperationsClient(ops).schema();
      assert.deepEqual(
        schema.types.map(({ type, count }) => ({ type, count })),
        [{ type: "adr", count: total }],
      );
      const search = await graphOperationsClient(ops).search({ type: "adr", query: "ADR 519" });
      assert.deepEqual(
        search.items.map((item) => item.id),
        ["adr-519"],
      );
    });
  } finally {
    await kernel.stop();
  }
});

void test("graph.schema and default graph.show do not request a full storage snapshot", async () => {
  const endpoints: (string | readonly string[])[] = [];
  const observation = {
    types: [{ type: "adr", count: 13000, fields: ["id"], kinds: [] }],
    relations: [],
    freshness: { verifiedAt: null, commitSha: null },
  };
  const kernel = makeStack(hostFixture(), {
    observe: () => Promise.resolve(observation),
    onRead: (ids) => {
      assert.ok(ids, "unexpected full graph read");
    },
    onEdges: (id) => endpoints.push(id),
  });
  await kernel.start();
  try {
    await kernel.use(operations, async (ops) => {
      await graphOperation.apply.call(ops, { requestId: "seed-target", changes: adrNineSeed });
      assert.deepEqual(await graphOperationsClient(ops).schema(), observation);
      assert.equal((await graphOperationsClient(ops).show({ id: "adr-0009" })).status, "found");
      assert.deepEqual(endpoints, [["adr-0009"]]);
    });
  } finally {
    await kernel.stop();
  }
});

const impactNode = (id: string, entityType: string) => sup(id, { kind: "node", value: { id, entityType } }, T0);

type SeedImpact = (changes: ReturnType<typeof sup>[]) => Promise<void>;
async function seedImpact(seed: SeedImpact) {
  const edge = (fromId: string, toId: string, relationType: string) => {
    const id = fromId + toId;
    return sup(id, { kind: "edge", value: { id, fromId, toId, relationType } }, T0);
  };
  await seed([
    impactNode("a", "service"),
    impactNode("b", "module"),
    impactNode("c", "service"),
    impactNode("d", "service"),
    edge("a", "b", "uses"),
    edge("b", "c", "uses"),
    edge("d", "a", "owns"),
  ]);
}

type GraphClient = ReturnType<typeof graphOperationsClient>;
type ImpactResult = Awaited<ReturnType<GraphClient["impact"]>>;
type WriteResult = Awaited<ReturnType<GraphClient["write"]>>;
const callImpact = (ops: Operations) => (input: Omit<ImpactInput, "id">) =>
  graphOperationsClient(ops).impact({ id: "a", ...input });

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
  const tool = (await mcpCall.listTools(ops)).tools.find(({ name }) => name === "madarch_impact");
  assert.deepEqual(tool?.inputSchema, ops.describe(graphOperation.impact.name)?.inputSchema);
  assert.ok(tool);
  const byRelation = await call({ edgeTypes: ["uses"], direction: "both" });
  assert.deepEqual(
    byRelation.items.map(({ id }) => id),
    ["b", "c"],
  );
  const filtered = await call({ edgeTypes: ["uses"], entityTypes: ["service"], direction: "both" });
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
async function checkImpactPages(ops: Operations, seed: SeedImpact) {
  const call = callImpact(ops);
  const first = await call({ limit: 1 });
  assert.equal(first.truncated, true);
  assert.deepEqual(first.countsByDepth, { 1: 2, 2: 1 });
  assert.deepEqual(first.countsByType, { module: 1, service: 2 });
  assert.ok(first.cursor);
  const second = await call({ limit: 1, cursor: first.cursor });
  assert.equal(Object.hasOwn(second, "countsByDepth"), false);
  assert.equal(Object.hasOwn(second, "countsByType"), false);
  assert.equal(second.revision, first.revision);
  assert.notEqual(second.items[0]?.id, first.items[0]?.id);
  assert.ok(second.cursor);
  await seed([
    impactNode("e", "service"),
    sup("ae", { kind: "edge", value: { id: "ae", fromId: "a", toId: "e", relationType: "uses" } }, T0),
  ]);
  await assert.rejects(call({ cursor: second.cursor }));
  await checkImpactSize(ops, seed);
}
void test("impact traverses visible dependencies and pages a consistent revision through MCP", async () => {
  const kernel = makeStack(hostFixture());
  await kernel.start();
  try {
    await kernel.use(operations, async (ops) => {
      const seed: SeedImpact = async (changes) => {
        await kernel.use(graphStorage, async (storage) => {
          const scope = { graphId: "a", subject: "alice", revision: "1" };
          const result = await storage.transaction(scope, new AbortController().signal, (tx) =>
            tx.upsert(changes.map(({ value }) => value)),
          );
          assert.equal(result.outcome, "committed");
        });
      };
      await seedImpact(seed);
      const client = graphOperationsClient(ops);
      const neighbors = await client.neighbors({ id: "a", direction: "out", evidence: true });
      assert.equal(neighbors.status, "found");
      assert.deepEqual(
        neighbors.items.map(({ toId }) => toId),
        ["b"],
      );
      assert.deepEqual(
        (await client.impact({ id: "a", to: "c" })).items.map(({ id }) => id),
        ["c"],
      );
      await checkImpactTraversal(ops);
      await checkImpactPages(ops, seed);
    });
  } finally {
    await kernel.stop();
  }
});

async function checkImpactSize(ops: Operations, seed: SeedImpact) {
  const changes = Array.from({ length: 16 }, (_, index) => {
    const id = `wide-${String(index)}`;
    return [
      impactNode(id, "service"),
      sup(
        id + "-edge",
        { kind: "edge", value: { id: id + "-edge", fromId: "a", toId: id, relationType: "x".repeat(3000) } },
        T0,
      ),
    ];
  }).flat();
  await seed(changes);
  const page = (await ops.invoke(graphOperation.impact.name, { id: "a", limit: 100 })) as ImpactResult;
  assert.equal(page.truncated, true);
  assert.ok(page.cursor);
  assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 32_768);
}

const text = "Keep a receipt";
const create = {
  type: "requirement",
  action: "create" as const,
  label: "card",
  input: { identifier: "FR-001", statement: text, status: "draft", evidence: "@local:proof:statement" },
};
const quote = {
  type: "quote",
  action: "create" as const,
  label: "quote",
  input: { text: "I saw it", author: "Reporter", context: "Interview" },
};
const grounding = await prepareProposedStatement(
  {
    requestId: "pilot-proof",
    text,
    language: "en",
    author: "agent",
    sourceId: "@local:quote:quote",
    evidence: {},
    validFrom: "2026-12-31T00:00:00.000Z",
  },
  "proof",
  { target: "card", field: "statement", id: "statement" },
);
const [proof, groundSource] = grounding.writes;
const ground = { ...groundSource, input: { ...groundSource.input, evidence: "quote" } };
const link = {
  type: "requirement",
  action: "relation.link" as const,
  input: {
    fromId: "@local:card:requirement",
    toId: "@local:proof:statement",
    relationType: "has-statement",
    evidence: "@local:proof:statement",
  },
};
const grant = (types: string[], via: string) => ({
  principalId: "alice",
  grantId: "pilot",
  workspaceId: "a",
  revision: "1",
  types,
  actions: ["create", "update", "read"],
  via,
  live: () => true,
});

const batch = { key: "pilot", writes: [quote, proof, ground, create, link] };
const rows = async (ops: Operations) => (await graphOperationsClient(ops).read()).items;
const stale = {
  type: "requirement",
  action: "update" as const,
  input: { id: "missing", expectedVersion: 8, patch: { statement: "Out of date" } },
};
async function assertPilotPreview(cli: Operations, mcp: Operations, limited: Operations, ops: Operations) {
  const signal = new AbortController().signal;
  const cliResult = await runCli(
    ["write", "--key", batch.key, "--writes", JSON.stringify(batch.writes), "--dry-run", "--json"],
    { operations: cli },
  );
  assert.equal(cliResult.exitCode, 0);
  const preview = (cliResult.output as { ok: true; data: unknown }).data;
  assert.deepEqual(await graphOperationsClient(cli).write({ ...batch, dryRun: true }, signal), preview);
  assert.deepEqual(preview, { outcome: "rolled_back", written: false, dryRun: true, valid: true });
  const unicodeKey = "\u{10400}".repeat(128);
  assert.deepEqual(await graphOperationsClient(cli).write({ ...batch, key: unicodeKey, dryRun: true }), preview);
  assert.deepEqual(preview, await invokeTool(mcp, "madarch_write", { ...batch, dryRun: true }, signal));
  assert.deepEqual(await rows(ops), []);
  const invalid = await graphOperationsClient(limited).write({ ...batch, writes: [{ ...create, input: {} }, quote] });
  assert.equal(invalid.outcome, "rolled_back");
  assert.equal(invalid.problems?.length, 2);
  const rolledBack = await graphOperationsClient(cli).write({ key: "rollback", writes: [quote, stale] });
  assert.equal(rolledBack.outcome, "rolled_back");
  assert.deepEqual(await rows(ops), []);
}
async function assertUnboundStatementRejected(cli: Operations, ops: Operations) {
  const statement = { type: proof.type, action: proof.action, label: proof.label, input: proof.input };
  const result = await graphOperationsClient(cli).write({ key: "dangling-proof", writes: [quote, statement, ground] });
  assert.equal(result.outcome, "rolled_back");
  assert.equal(result.problems?.[0]?.code, "binding_required");
  assert.deepEqual(await rows(ops), []);
}

async function assertUnresolvedReference(cli: Operations, ops: Operations) {
  const writes = [quote, { ...ground, input: { ...ground.input, fromId: "@local:absent:statement" } }];
  const result = await graphOperationsClient(cli).write({ key: "unresolved", writes });
  assert.equal(result.outcome, "rolled_back");
  assert.equal(result.problems?.[0]?.code, "unresolved_local_reference");
  assert.equal(result.problems[0].path, "/writes/1/input");
  assert.deepEqual(await rows(ops), []);
}
async function assertPilotCommit(cli: Operations, ops: Operations) {
  await assertPilotCommittedBatch(cli, ops);
  await assertFragmentConflict(cli, ops);
}
async function assertPilotCommittedBatch(cli: Operations, ops: Operations) {
  const client = graphOperationsClient(cli);
  const committed = await client.write(batch);
  assert.equal(committed.outcome, "committed");
  assert.equal(committed.written, true);
  assert.equal(committed.replayed, false);
  assert.ok(committed.results);
  assert.deepEqual(
    committed.results.map(({ action }) => action),
    batch.writes.map(({ action }) => action),
  );
  assert.ok(committed.results.every(({ id, version }) => id && version > 0));
  assert.equal((await rows(ops)).length, 5);
  assert.deepEqual(await client.write(batch), { ...committed, written: false, replayed: true });
  const conflict = await client.write({ ...batch, writes: [quote] });
  assert.equal(problemCode(conflict), "idempotency_conflict");
}
async function assertFragmentConflict(cli: Operations, ops: Operations) {
  const output = await graphOperationsClient(ops).text({ id: "FR-001", field: "statement" });
  assert.equal(output.status, "found");
  assert.ok(output.fragments);
  assert.equal(output.fragments[0]?.field, "statement");
  const fragmentMismatch = await graphOperationsClient(cli).write({
    key: "stale-fragment",
    writes: [
      {
        ...stale,
        input: { ...stale.input, id: output.id, expectedVersion: 1 },
        fragments: output.fragments.map((fragment) => ({ ...fragment, digest: "0".repeat(64) })),
      },
    ],
  });
  assert.equal(problemCode(fragmentMismatch), "fragment_conflict");
  assert.equal((await rows(ops)).length, 5);
}
const problemCode = (result: WriteResult) =>
  result.outcome === "rolled_back" ? result.problems?.[0]?.code : undefined;

async function assertHumanConfirmation(ops: Operations, cli: Operations) {
  const web = ops.forWeb?.();
  assert.ok(web);
  const found = await graphOperationsClient(ops).text({ id: "FR-001", field: "statement" });
  assert.equal(found.status, "found");
  const { id } = found;
  const input = (expectedVersion: number, key: string): WriteInput => ({
    key,
    writes: [{ type: "requirement", action: "confirm", input: { id, expectedVersion } }],
  });
  const valid = input(1, "confirm-version");
  assert.equal(problemCode(await graphOperationsClient(cli).write(valid)), "forbidden");
  assert.equal(problemCode(await graphOperationsClient(web).write(input(8, "stale-confirm"))), "version_conflict");
  const confirmed = await graphOperationsClient(web).write(valid);
  assert.equal(confirmed.outcome, "committed");
  assert.deepEqual(confirmed.results, [{ action: "confirm", id, version: 1, status: "confirmed" }]);
  assert.equal(problemCode(await graphOperationsClient(cli).write(valid)), "forbidden");
}
async function assertConfirmationVersion(ops: Operations, version: number, confirmed: boolean) {
  const result = await graphOperationsClient(ops).show({ id: "FR-001", include: ["fields"] });
  assert.equal(result.status, "found");
  assert.equal(result.fields?.version, version);
  const confirmation = result.fields.confirmation;
  const confirmationVersion =
    confirmation && typeof confirmation === "object" && "version" in confirmation ? confirmation.version : undefined;
  assert.equal(confirmationVersion === version, confirmed);
}
async function assertVersionedUpdate(cli: Operations) {
  const client = graphOperationsClient(cli);
  const matches = await client.search({ type: "requirement" });
  const found = await client.show({ id: "FR-001" });
  assert.equal(found.status, "found");
  assert.deepEqual(
    matches.items.map(({ id }) => id),
    [found.id],
  );
  const { id } = found;
  assert.ok(id);
  const writes: WriteInput["writes"] = [
    { type: "requirement", action: "update", input: { id, expectedVersion: 1, patch: { type: "functional" } } },
  ];
  const changed = await client.write({ key: "update-version", writes });
  assert.deepEqual(changed, {
    outcome: "committed",
    written: true,
    replayed: false,
    results: [{ action: "update", id, version: 2, status: "updated" }],
  });
  const staleResult = await client.write({ key: "new-key-stale-version", writes });
  assert.equal(problemCode(staleResult), "version_conflict");
}
async function assertRepeatUpdate(cli: Operations, ops: Operations) {
  const client = graphOperationsClient(cli);
  const found = await client.show({ id: "FR-001" });
  assert.equal(found.status, "found");
  const { id } = found;
  const patch = { type: "functional" };
  const write = (key: string, expectedVersion?: number) =>
    client.write({
      key,
      writes: [
        {
          type: "requirement",
          action: "update",
          input: { id, patch, ...(expectedVersion === undefined ? {} : { expectedVersion }) },
        },
      ],
    });
  const missing = await write("no-version");
  assert.equal(missing.outcome, "rolled_back");
  await assertConfirmationVersion(ops, 2, false);
  const result = await write("repeat-update", 2);
  assert.equal(result.outcome, "committed");
  assert.deepEqual(result.results, [{ action: "update", id, version: 3, status: "updated" }]);
  await assertConfirmationVersion(ops, 3, false);
}
async function checkCompactTypeDiscovery(ops: Operations) {
  const client = graphOperationsClient(ops);
  const listed = await client.types();
  assert.ok("types" in listed);
  assert.ok(listed.types.some(({ type }) => type === "requirement"));
  const detail = await client.types({ type: "requirement" });
  assert.ok("fields" in detail);
  assert.ok(detail.fields.some(({ name }) => name === "statement"));
  assert.deepEqual(await client.search({ type: "requirement", offset: 0 }), { items: [], total: 0 });
}

void test("write resolves escaped local diagram targets without rewriting unrelated JSON", () => {
  const entities = new Map([["card", { id: "adr-9", entityType: "adr" }]]);
  const elements = String.raw`[{"targetRef":"\u0040local:card:adr","label":"Card"}]`;
  const ordinary = '[ {"targetRef": "adr-8"} ]';
  const unrelated = String.raw`[{"label":"\u0040local:card:adr"}]`;
  assert.deepEqual(
    resolveEvidenceInput({ elements, ordinary, unrelated }, entities, ["elements", "ordinary", "unrelated"]),
    {
      elements: '[{"targetRef":"adr-9","label":"Card"}]',
      ordinary,
      unrelated,
    },
  );
});

function assertWriteAudiences(audit: readonly OperationReceipt[]): void {
  const writeVia = audit
    .filter(({ operation }) => operation === graphOperation.write.name)
    .map(({ audit }) => audit?.via);
  assert.ok(writeVia.includes("cli") && writeVia.includes("mcp"));
}

void test("universal write previews, rolls back, replays and enforces each type grant", async () => {
  const host = hostFixture();
  const audit: OperationReceipt[] = [];
  host.setPermissions([
    "graph.write",
    "graph.read",
    "requirement.write",
    "quote.write",
    "statement.write",
    "quote.read",
    "statement.read",
    "requirement.read",
  ]);
  const kernel = makeStack(host, undefined, audit);
  await kernel.start();
  try {
    await kernel.use(operations, async (ops) => {
      const cli = ops.forClient?.(grant(["doc.requirement", "doc.quote", "doc.statement"], "cli"));
      const mcp = ops.forClient?.(grant(["doc.requirement", "doc.quote", "doc.statement"], "mcp"));
      const limited = ops.forClient?.(grant(["doc.requirement"], "cli"));
      assert.ok(cli && mcp && limited);
      await checkCompactTypeDiscovery(cli);
      await assertPilotPreview(cli, mcp, limited, ops);
      await assertUnboundStatementRejected(cli, ops);
      await assertUnresolvedReference(cli, ops);
      await assertPilotCommit(cli, ops);
      await assertHumanConfirmation(ops, cli);
      await assertConfirmationVersion(ops, 1, true);
      await assertVersionedUpdate(cli);
      await assertRepeatUpdate(cli, ops);
      assertWriteAudiences(audit);
    });
  } finally {
    await kernel.stop();
  }
});

function fillAuthority(permissions: string[], prefixes: readonly string[]) {
  const rule = {
    ruleId: "fill-rule",
    revision: "1",
    name: "Fill",
    workspaceId: "a",
    principalId: "alice",
    operation: "fill.run",
    permissions,
    enabled: true,
    input: {},
    trigger: { manual: true as const },
  };
  return buildRunAuthority(
    rule,
    {
      runId: "fill-run",
      ruleId: rule.ruleId,
      ruleRevision: "1",
      name: rule.name,
      workspaceId: "a",
      principalId: "alice",
      status: "running",
      startedAt: T0,
    },
    prefixes,
  );
}
function scopedGraphClient(ops: ScopedOperations, authority: ReturnType<typeof fillAuthority>, permissions: string[]) {
  return graphOperationsClient({
    invoke: (name, input, signal) =>
      ops.invoke(authority, permissions, name, input, signal ?? AbortSignal.timeout(2000), () => undefined),
  });
}

function assertQuoteValidation(allowed: Awaited<ReturnType<ReturnType<typeof graphOperationsClient>["write"]>>) {
  assert.equal(allowed.outcome, "rolled_back");
  const issue = allowed.problems?.[0];
  assert.ok(issue);
  assert.match(issue.path, /^\/writes\/0\/input/);
  assert.notEqual(issue.code, "write_unavailable");
  assert.match(issue.nextAction, /madarch types quote --json/);
  assert.doesNotMatch(issue.nextAction, /graph\.write|FR-\d+/);
}

void test("fill automation can dispatch graph.write but cannot write an unlisted type", async () => {
  const host = hostFixture();
  const permissions = ["graph.write", "quote.write", "requirement.write"];
  host.setPermissions(permissions);
  const authority = fillAuthority(permissions, ["quote"]);
  const kernel = makeStack(host, undefined, []);
  await kernel.start();
  try {
    await kernel.use(scopedOperations, async (ops) => {
      const client = scopedGraphClient(ops, authority, permissions);
      const allowed = await client.write({ key: "allowed", writes: [{ ...quote, input: {} }] });
      assertQuoteValidation(allowed);
      const denied = await client.write({ key: "denied", writes: [create] });
      assert.equal(denied.outcome, "rolled_back");
      assert.equal(denied.problems?.[0]?.code, "write_unavailable");
    });
  } finally {
    await kernel.stop();
  }
});

async function seedFillSource(ops: Operations) {
  const cli = ops.forClient?.(grant(["doc.quote"], "cli"));
  assert.ok(cli);
  const seeded = await graphOperationsClient(cli).write({ key: "fill-source", writes: [quote] });
  assert.equal(seeded.outcome, "committed");
  const sourceId = seeded.results?.[0]?.id;
  assert.ok(sourceId);
  return sourceId;
}

void test("a scoped fill.run authority can commit a grounded graph.write package", async () => {
  const host = hostFixture();
  const permissions = [
    "graph.write",
    "graph.read",
    "quote.write",
    "quote.read",
    "requirement.write",
    "statement.write",
  ];
  host.setPermissions(permissions);
  const authority = fillAuthority(permissions, ["requirement", "statement"]);
  const kernel = makeStack(host, undefined, []);
  await kernel.start();
  try {
    const sourceId = await kernel.use(operations, seedFillSource);
    await kernel.use(scopedOperations, async (ops) => {
      const writes = [proof, { ...ground, input: { ...ground.input, toId: sourceId } }, create, link];
      const value = await scopedGraphClient(ops, authority, permissions).write({ key: "fill-proposal", writes });
      assert.equal(value.outcome, "committed", JSON.stringify(value));
    });
    await kernel.use(operations, async (ops) => {
      assert.equal((await rows(ops)).length, 5);
    });
  } finally {
    await kernel.stop();
  }
});
