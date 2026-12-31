import { graphOperationsClient } from "../packages/contracts/graph/src/operations.ts";
import { buildRunAuthority } from "../apps/madarch/src/automation.ts";
import { prepareProposedStatement } from "../plugins/entity/statement/src/intake.ts";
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
import {
  operations,
  operationWriteTransaction,
  scopedOperations,
  type Operations,
  type OperationContext,
} from "../packages/contracts/operations/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { createGraphOperations, graphOperations } from "../plugins/data/graph-operations/src/index.ts";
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
  onEdges?: (id: string) => void;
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
    opaque: { graphId: s.graphId },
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
        const { kind, value } = fact as { kind: string; value: Record<string, unknown> };
        return (
          kind === "node" &&
          (type === undefined || type === value.entityType) &&
          (fields ?? []).every(({ field, value: expected }) => value[field] === expected)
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
    return Promise.resolve(
      [...(rows.get(scope.graphId)?.values() ?? [])].filter(({ fact }) => {
        const edge = fact as { kind: string; value: { fromId?: string; toId?: string } };
        return edge.kind === "edge" && (edge.value.fromId === id || edge.value.toId === id);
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

const adrNineSeed = [
  {
    kind: "support",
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

async function checkTypedAdr(ops: Operations) {
  const client = graphOperationsClient(ops);
  assert.equal((await client.search({ type: "adr" })).items[0]?.id, "adr-0009");
  assert.equal((await client.show({ id: "ADR-0009" })).status, "found");
  const text = await client.text({ id: "ADR-0009" });
  assert.equal(text.status, "found");
  assert.equal(text.text, "Storage decision");
}

void test("graph.search returns identifier as key and graph.show/text resolve it (adr)", async () => {
  const kernel = makeStack(hostFixture());
  await kernel.start();
  try {
    await kernel.use(operations, async (ops) => {
      assert.deepEqual(await ops.invoke("graph.apply", { requestId: "seed-adr-9", changes: adrNineSeed }), {
        outcome: "committed",
      });
      await checkTypedAdr(ops);
      const res = (await ops.invoke("graph.search", { type: "adr" })) as {
        items: Array<{ id: string; key: string | null }>;
      };
      assert.deepEqual(
        res.items.map((item) => ({ id: item.id, key: item.key })),
        [{ id: "adr-0009", key: "ADR-0009" }],
      );
      const shown = (await ops.invoke("graph.show", { id: "ADR-0009" })) as {
        status: string;
        id: string;
        key: string | null;
      };
      assert.deepEqual(
        { status: shown.status, id: shown.id, key: shown.key },
        { status: "found", id: "adr-0009", key: "ADR-0009" },
      );
      const text = (await ops.invoke("graph.text", { id: "ADR-0009" })) as {
        status: string;
        id: string;
        field: string;
        text: string;
      };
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
      await ops.invoke("graph.apply", {
        requestId: "seed-text-target",
        changes: adrNineSeed,
      });
      reads.length = 0;
      for (const id of ["adr-0009", "ADR-0009"]) {
        const result = (await ops.invoke("graph.text", { id })) as { text?: string };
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
      await ops.invoke("graph.apply", {
        requestId: "seed-target",
        changes: adrNineSeed.map((change) => ({ ...change, value: { ...change.value, id: "node:adr-0009" } })),
      });
      reads.length = 0;
      assert.deepEqual(await ops.invoke("graph.show", { id: "adr-0009", include: [] }), {
        status: "found",
        id: "adr-0009",
        type: "adr",
        key: "ADR-0009",
        title: "Storage",
        freshness: { verifiedAt: null, commitSha: null },
      });
      assert.deepEqual(reads, [["node:adr-0009"]]);
      reads.length = 0;
      const alias = await ops.invoke("graph.show", { id: "ADR-0009", include: [] });
      assert.equal((alias as { status: string }).status, "found");
      assert.deepEqual(reads, [["node:ADR-0009"]]);
    });
  } finally {
    await kernel.stop();
  }
});

type BatchPage = { items: { id: string; node: unknown }[]; processed: number; total: number; hasMore: boolean };

const batchSeedIds = ["first", "second", "oversized"];
const batchSeedChanges = batchSeedIds.map((id, index) => ({
  kind: "support",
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
      assert.deepEqual(await ops.invoke("graph.apply", { requestId: "batch-seed", changes }), { outcome: "committed" });
      const input = { ids: ["missing", ...batchSeedIds], fields: ["text"] };
      const result = (await ops.invoke("graph.batch_get", input)) as BatchPage;
      assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 64 * 1024);
      assert.equal(result.hasMore, true);
      assert.equal(result.processed, 2);
      assert.equal(result.total, 4);
      assert.deepEqual(
        result.items.map(({ id }) => id),
        ["missing", "first"],
      );
      assert.equal(result.items[0]?.node, null);
      const next = (await ops.invoke("graph.batch_get", {
        ...input,
        ids: input.ids.slice(result.processed),
      })) as typeof result;
      assert.equal(next.hasMore, true);
      assert.deepEqual(
        next.items.map(({ id }) => id),
        ["second"],
      );
      const oversized = (await ops.invoke("graph.batch_get", { ...input, ids: ["oversized"] })) as typeof result;
      assert.equal(oversized.hasMore, false);
      assert.equal(oversized.processed, 1);
      assert.deepEqual(oversized.items, [{ status: "too_large", node: null }]);
      await assert.rejects(
        () => ops.invoke("graph.batch_get", { ids: Array<string>(101).fill("first") }),
        /Invalid input/,
      );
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
      assert.deepEqual(await ops.invoke("graph.apply", { requestId: "seed-many", changes }), { outcome: "committed" });
      const schema = (await ops.invoke("graph.schema", {})) as { types: { type: string; count: number }[] };
      assert.deepEqual(
        schema.types.map(({ type, count }) => ({ type, count })),
        [{ type: "adr", count: total }],
      );
      const search = (await ops.invoke("graph.search", { type: "adr", query: "ADR 519" })) as {
        items: { id: string }[];
      };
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
  const endpoints: string[] = [];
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
      await ops.invoke("graph.apply", { requestId: "seed-target", changes: adrNineSeed });
      assert.deepEqual(await ops.invoke("graph.schema", {}), observation);
      assert.equal(((await ops.invoke("graph.show", { id: "adr-0009" })) as { status: string }).status, "found");
      assert.deepEqual(endpoints, ["adr-0009"]);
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
  const tool = (await mcpCall.listTools(ops)).tools.find(({ name }) => name === "madarch_impact");
  assert.deepEqual(tool?.inputSchema, ops.describe("graph.impact")?.inputSchema);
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
  assert.deepEqual(Reflect.get(first, "countsByDepth"), { 1: 2, 2: 1 });
  assert.deepEqual(Reflect.get(first, "countsByType"), { module: 1, service: 2 });
  assert.ok(first.cursor);
  const second = await call({ limit: 1, cursor: first.cursor });
  assert.equal(Object.hasOwn(second, "countsByDepth"), false);
  assert.equal(Object.hasOwn(second, "countsByType"), false);
  assert.equal(second.revision, first.revision);
  assert.notEqual(second.items[0]?.id, first.items[0]?.id);
  assert.ok(second.cursor);
  await seed([impactNode("e", "service")]);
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
  const page = await callImpact(ops)({ limit: 100 });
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
const rows = async (ops: Operations) => ((await ops.invoke("graph.read", {})) as { items: unknown[] }).items;
const stale = {
  type: "requirement",
  action: "update",
  input: { id: "missing", expectedVersion: 8, patch: { statement: "Out of date" } },
};
async function assertPilotPreview(cli: Operations, mcp: Operations, limited: Operations, ops: Operations) {
  const signal = new AbortController().signal;
  const cliResult = await runCli(
    ["write", "--key", batch.key, "--writes", JSON.stringify(batch.writes), "--dry-run", "--json"],
    { operations: cli },
  );
  assert.equal(cliResult.exitCode, 0);
  const preview = cliResult.output;
  assert.deepEqual(await graphOperationsClient(cli).write({ ...batch, dryRun: true }, signal), preview);
  assert.deepEqual(preview, { outcome: "rolled_back", written: false, dryRun: true, valid: true });
  assert.deepEqual(preview, await invokeTool(mcp, "madarch_write", { ...batch, dryRun: true }, signal));
  assert.deepEqual(await rows(ops), []);
  const invalid = await limited.invoke("graph.write", { ...batch, writes: [{ ...create, input: {} }, quote] });
  assert.equal((invalid as { problems: unknown[] }).problems.length, 2);
  const rolledBack = await cli.invoke("graph.write", { key: "rollback", writes: [quote, stale] });
  assert.equal((rolledBack as { outcome: string }).outcome, "rolled_back");
  assert.deepEqual(await rows(ops), []);
}
async function assertUnboundStatementRejected(cli: Operations, ops: Operations) {
  const statement = { type: proof.type, action: proof.action, label: proof.label, input: proof.input };
  const result = (await cli.invoke("graph.write", { key: "dangling-proof", writes: [quote, statement, ground] })) as {
    outcome: string;
    problems: { code: string }[];
  };
  assert.equal(result.outcome, "rolled_back");
  assert.equal(result.problems[0]?.code, "binding_required");
  assert.deepEqual(await rows(ops), []);
}

async function assertUnresolvedReference(cli: Operations, ops: Operations) {
  const writes = [quote, { ...ground, input: { ...ground.input, fromId: "@local:absent:statement" } }];
  const result = (await cli.invoke("graph.write", { key: "unresolved", writes })) as {
    outcome: string;
    problems: { code: string; path: string }[];
  };
  assert.equal(result.outcome, "rolled_back");
  assert.equal(result.problems[0]?.code, "unresolved_local_reference");
  assert.equal(result.problems[0].path, "/writes/1/input");
  assert.deepEqual(await rows(ops), []);
}
async function assertPilotCommit(cli: Operations, ops: Operations) {
  await assertPilotCommittedBatch(cli, ops);
  await assertFragmentConflict(cli, ops);
}
async function assertPilotCommittedBatch(cli: Operations, ops: Operations) {
  const committed = (await cli.invoke("graph.write", batch)) as {
    outcome: string;
    written: boolean;
    replayed: boolean;
    results: { action: string; id: string; version: number }[];
  };
  assert.equal(committed.outcome, "committed");
  assert.equal(committed.written, true);
  assert.equal(committed.replayed, false);
  assert.deepEqual(
    committed.results.map(({ action }) => action),
    batch.writes.map(({ action }) => action),
  );
  assert.ok(committed.results.every(({ id, version }) => id && version > 0));
  assert.equal((await rows(ops)).length, 5);
  assert.deepEqual(await cli.invoke("graph.write", batch), { ...committed, written: false, replayed: true });
  const conflict = (await cli.invoke("graph.write", { ...batch, writes: [quote] })) as {
    problems: { code: string }[];
  };
  assert.equal(conflict.problems[0]?.code, "idempotency_conflict");
}
async function assertFragmentConflict(cli: Operations, ops: Operations) {
  const output = (await ops.invoke("graph.text", { id: "FR-001", field: "statement" })) as {
    id: string;
    fragments: { field: string; id: string; digest: string }[];
  };
  assert.equal(output.fragments[0]?.field, "statement");
  const fragmentMismatch = (await cli.invoke("graph.write", {
    key: "stale-fragment",
    writes: [
      {
        ...stale,
        input: { ...stale.input, id: output.id, expectedVersion: 1 },
        fragments: output.fragments.map((fragment) => ({ ...fragment, digest: "0".repeat(64) })),
      },
    ],
  })) as { problems: { code: string }[] };
  assert.equal(fragmentMismatch.problems[0]?.code, "fragment_conflict");
  assert.equal((await rows(ops)).length, 5);
}
async function assertHumanConfirmation(ops: Operations, cli: Operations) {
  const web = ops.forWeb?.();
  assert.ok(web);
  const { id } = (await ops.invoke("graph.text", { id: "FR-001", field: "statement" })) as { id: string };
  const input = (expectedVersion: number, key: string) => ({
    key,
    writes: [{ type: "requirement", action: "confirm", input: { id, expectedVersion } }],
  });
  const code = (result: unknown) => (result as { problems?: { code: string }[] }).problems?.[0]?.code;
  const valid = input(1, "confirm-version");
  assert.equal(code(await cli.invoke("graph.write", valid)), "forbidden");
  assert.equal(code(await web.invoke("graph.write", input(8, "stale-confirm"))), "version_conflict");
  const confirmed = (await web.invoke("graph.write", valid)) as { outcome: string; results: unknown[] };
  assert.equal(confirmed.outcome, "committed");
  assert.deepEqual(confirmed.results, [{ action: "confirm", id, version: 1, status: "confirmed" }]);
  assert.equal(code(await cli.invoke("graph.write", valid)), "forbidden");
}
async function assertConfirmationVersion(ops: Operations, version: number, confirmed: boolean) {
  const result = (await ops.invoke("graph.show", { id: "FR-001", include: ["fields"] })) as {
    fields: { version: number; confirmation?: { version: number } };
  };
  assert.equal(result.fields.version, version);
  assert.equal(result.fields.confirmation?.version === version, confirmed);
}
async function assertVersionedUpdate(cli: Operations) {
  const matches = (await cli.invoke("graph.search", { type: "requirement" })) as { items: { id: string }[] };
  const found = (await cli.invoke("graph.show", { id: "FR-001" })) as { id: string };
  assert.deepEqual(
    matches.items.map(({ id }) => id),
    [found.id],
  );
  const { id } = found;
  assert.ok(id);
  const writes = [
    { type: "requirement", action: "update", input: { id, expectedVersion: 1, patch: { type: "functional" } } },
  ];
  const changed = await cli.invoke("graph.write", { key: "update-version", writes });
  assert.deepEqual(changed, {
    outcome: "committed",
    written: true,
    replayed: false,
    results: [{ action: "update", id, version: 2, status: "updated" }],
  });
  const staleResult = (await cli.invoke("graph.write", { key: "new-key-stale-version", writes })) as {
    problems: { code: string }[];
  };
  assert.equal(staleResult.problems[0]?.code, "version_conflict");
}
async function assertRepeatUpdate(cli: Operations, ops: Operations) {
  const { id } = (await cli.invoke("graph.show", { id: "FR-001" })) as { id: string };
  const patch = { type: "functional" };
  const write = (key: string, input: unknown) =>
    cli.invoke("graph.write", { key, writes: [{ type: "requirement", action: "update", input }] });
  const missing = (await write("no-version", { id, patch })) as { outcome: string };
  assert.equal(missing.outcome, "rolled_back");
  await assertConfirmationVersion(ops, 2, false);
  const result = (await write("repeat-update", { id, expectedVersion: 2, patch })) as { results: unknown[] };
  assert.deepEqual(result.results, [{ action: "update", id, version: 3, status: "updated" }]);
  await assertConfirmationVersion(ops, 3, false);
}
async function checkTypedTypeAndCollection(ops: Operations) {
  const client = graphOperationsClient(ops);
  const listed = await client.types();
  assert.ok("types" in listed);
  const collection = listed.types.find((entry) => entry.collection);
  assert.ok(collection);
  assert.ok("schema" in (await client.types({ type: collection.type })));
  assert.deepEqual(await client.search({ type: collection.type, offset: 0 }), { items: [], total: 0 });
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
      await checkTypedTypeAndCollection(cli);
      await assertPilotPreview(cli, mcp, limited, ops);
      await assertUnboundStatementRejected(cli, ops);
      await assertUnresolvedReference(cli, ops);
      await assertPilotCommit(cli, ops);
      await assertHumanConfirmation(ops, cli);
      await assertConfirmationVersion(ops, 1, true);
      await assertVersionedUpdate(cli);
      await assertRepeatUpdate(cli, ops);
      assert.ok(audit.some((receipt) => receipt.operation === "graph.write" && receipt.audit?.via === "cli"));
      assert.ok(audit.some((receipt) => receipt.operation === "graph.write" && receipt.audit?.via === "mcp"));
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
void test("fill automation can dispatch graph.write but cannot write an unlisted type", async () => {
  const host = hostFixture();
  const permissions = ["graph.write", "quote.write", "requirement.write"];
  host.setPermissions(permissions);
  const authority = fillAuthority(permissions, ["quote"]);
  const kernel = makeStack(host, undefined, []);
  await kernel.start();
  try {
    await kernel.use(scopedOperations, async (ops) => {
      const write = (key: string, writes: unknown[]) =>
        ops.invoke(authority, permissions, "graph.write", { key, writes }, AbortSignal.timeout(2000), () => undefined);
      const allowed = (await write("allowed", [{ ...quote, input: {} }])) as {
        outcome: string;
        problems: { code: string; path: string }[];
      };
      assert.equal(allowed.outcome, "rolled_back");
      assert.match(allowed.problems[0]?.path ?? "", /^\/writes\/0\/input/);
      assert.notEqual(allowed.problems[0]?.code, "write_unavailable");
      const denied = (await write("denied", [create])) as { outcome: string; problems: { code: string }[] };
      assert.equal(denied.outcome, "rolled_back");
      assert.equal(denied.problems[0]?.code, "write_unavailable");
    });
  } finally {
    await kernel.stop();
  }
});

async function seedFillSource(ops: Operations) {
  const cli = ops.forClient?.(grant(["doc.quote"], "cli"));
  assert.ok(cli);
  const seeded = (await cli.invoke("graph.write", { key: "fill-source", writes: [quote] })) as {
    outcome: string;
    results: { id: string }[];
  };
  assert.equal(seeded.outcome, "committed");
  const sourceId = seeded.results[0]?.id;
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
      const value = await ops.invoke(
        authority,
        permissions,
        "graph.write",
        { key: "fill-proposal", writes },
        AbortSignal.timeout(2000),
        () => undefined,
      );
      assert.equal((value as { outcome: string }).outcome, "committed", JSON.stringify(value));
    });
    await kernel.use(operations, async (ops) => {
      assert.equal((await rows(ops)).length, 5);
    });
  } finally {
    await kernel.stop();
  }
});
