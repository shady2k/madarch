import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  graph,
  graphStorage,
  GRAPH_EVENTS,
  type GraphStorage,
  type Justification,
} from "../packages/contracts/graph/src/index.ts";
import type { OperationProvider } from "../packages/contracts/operations/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { createGraphOperations, graphOperations } from "../plugins/data/graph-operations/src/index.ts";

const T0 = "2026-01-01T00:00:00.000Z";
const TARGET_FILE = "file-5bf97a9a94060f8d9e2e8cf63b7c18054d0ae15903dd7764de1ad50132441466";

type Fact = { readonly kind: string; readonly value: Record<string, unknown> };
type Stats = { fullScans: number; getByIds: number; readNodes: number; readEdges: number; rowsRead: number };
type ImpactItem = {
  id: string;
  type: string;
  depth: number;
  path: Array<{ from: string; to: string; relation: string; reversed: boolean }>;
};
type ImpactResult = {
  revision: string;
  countsByDepth?: Record<string, number>;
  countsByType?: Record<string, number>;
  items: ImpactItem[];
  truncated: boolean;
  cursor?: string;
};
const zero = (): Stats => ({ fullScans: 0, getByIds: 0, readNodes: 0, readEdges: 0, rowsRead: 0 });

function addNode(rows: Map<string, Justification>, id: string, entityType: string) {
  rows.set(`node:${id}`, {
    id: `node:${id}`,
    fact: { kind: "node", value: { id, entityType, title: id } },
    validFrom: T0,
  });
}

function addEdge(
  rows: Map<string, Justification>,
  id: string,
  fromId: string,
  toId: string,
  relationType = "code.depends_on",
) {
  rows.set(`edge:${id}`, {
    id: `edge:${id}`,
    fact: { kind: "edge", value: { id, relationType, fromId, toId, active: true } },
    validFrom: T0,
  });
}

function addBackground(rows: Map<string, Justification>, count: number) {
  for (let i = 0; i < count; i++) {
    const id = `file-bg-${String(i)}`;
    addNode(rows, id, "file");
    addEdge(rows, `edge-bg-${String(i)}`, id, `file-bg-${String((i + 1) % count)}`, "code.imports");
  }
}

function makeStorage(rows: Map<string, Justification>, stats: Stats): GraphStorage {
  const track = (xs: Justification[]) => {
    stats.rowsRead += xs.length;
    return Promise.resolve(xs);
  };
  return {
    transaction: () => Promise.resolve({ outcome: "committed" }),
    read: () => ((stats.fullScans += 1), track([...rows.values()])),
    getByIds: (_s, ids) => {
      stats.getByIds += 1;
      return track(ids.flatMap((id) => (rows.has(id) ? [rows.get(id) as Justification] : [])));
    },
    readEdges: (_s, ep) => {
      stats.readEdges += 1;
      return track(
        [...rows.values()].filter((r) => {
          const f = r.fact as Fact;
          return f.kind === "edge" && (f.value["fromId"] === ep || f.value["toId"] === ep);
        }),
      );
    },
    readNodes: (_s, type, _sig, fields) => {
      stats.readNodes += 1;
      return track(
        [...rows.values()].filter((r) => {
          const f = r.fact as Fact;
          if (f.kind !== "node") return false;
          if (type !== undefined && f.value["entityType"] !== type) return false;
          return (fields ?? []).every((p) => f.value[p.field] === p.value);
        }),
      );
    },
  };
}

function createTestKernel(storage: GraphStorage, onProvider: (p: OperationProvider) => void) {
  return createKernel({
    plugins: [
      {
        manifest: { version: "0.1.0", id: "s", requires: [], provides: [graphStorage] },
        setup: (c) => {
          c.provide(graphStorage, storage);
        },
      },
      createGraph(),
      createGraphOperations({
        resolveScope: (c) => ({ graphId: c.workspaceId, subject: c.principal.id, revision: c.revision }),
        onAccessChange: () => () => {},
      }),
      {
        manifest: { version: "0.1.0", id: "c", requires: [graphOperations], provides: [] },
        setup: (c) => {
          onProvider(c.get(graphOperations) as OperationProvider);
        },
      },
    ],
    grants: {
      s: { read: [], provide: [graphStorage] },
      "system.graph": { read: [graphStorage], provide: [{ ...graph, extensions: GRAPH_EVENTS }] },
      "graph-operations": { read: [graph], provide: [graphOperations] },
      c: { read: [graphOperations], provide: [] },
    },
  });
}

async function boot(rows: Map<string, Justification>, allowedTypes: readonly string[]) {
  const stats = zero();
  let provider!: OperationProvider;
  const kernel = createTestKernel(makeStorage(rows, stats), (p) => (provider = p));
  await kernel.start();
  const op = provider.operations.find((entry) => entry.name === "graph.impact");
  assert.ok(op, "graph.impact operation must exist");
  const impact = async (input: Record<string, unknown>, types: readonly string[] = allowedTypes) =>
    (await op.handler(input, {
      workspaceId: "w1",
      revision: "r1",
      principal: { id: "u1", types: [...types] },
      permissions: ["graph.read"],
      signal: new AbortController().signal,
    } as Parameters<typeof op.handler>[1])) as ImpactResult;
  return { kernel, stats, impact, reset: () => Object.assign(stats, zero()) };
}

function seedAclGraph() {
  const rows = new Map<string, Justification>();
  addBackground(rows, 200);
  for (const [id, type] of [
    ["target", "file"],
    ["mid-comp", "component"],
    ["req-1", "requirement"],
    ["secret-mid", "secret"],
    ["req-hidden", "requirement"],
    ["req-other-rel", "requirement"],
    ["dep-out", "service"],
  ] as const) {
    addNode(rows, id, type);
  }
  addEdge(rows, "e1", "mid-comp", "target", "code.depends_on");
  addEdge(rows, "e2", "req-1", "mid-comp", "code.depends_on");
  addEdge(rows, "e3", "secret-mid", "target", "code.depends_on");
  addEdge(rows, "e4", "req-hidden", "secret-mid", "code.depends_on");
  addEdge(rows, "e5", "req-other-rel", "target", "docs.mentions");
  addEdge(rows, "e-out", "target", "dep-out", "code.uses");
  return rows;
}

async function testBoundedEmptyResult() {
  const rows = new Map<string, Justification>();
  addBackground(rows, 1500);
  addNode(rows, TARGET_FILE, "file");
  addNode(rows, "file-dep-1", "file");
  addNode(rows, "comp-dep-2", "component");
  addNode(rows, "svc-dep-3", "service");
  addEdge(rows, "e-d1", "file-dep-1", TARGET_FILE);
  addEdge(rows, "e-d2", "comp-dep-2", "file-dep-1");
  addEdge(rows, "e-d3", "svc-dep-3", "comp-dep-2");

  const env = await boot(rows, ["file", "component", "service", "requirement", "adr"]);
  try {
    const res = await env.impact({
      id: TARGET_FILE,
      direction: "dependents",
      depth: 3,
      entityTypes: ["requirement", "adr"],
    });
    assert.deepEqual(res.items, []);
    assert.equal(res.truncated, false);
    assert.equal(env.stats.fullScans, 0);
    assert.equal(env.stats.readEdges, 3);
    assert.ok(env.stats.rowsRead <= 15, `expected bounded rowsRead, got ${String(env.stats.rowsRead)}`);
  } finally {
    await env.kernel.stop();
  }
}

async function testPaginationAndAcl(env: Awaited<ReturnType<typeof boot>>) {
  const page1 = await env.impact({
    id: "target",
    direction: "dependents",
    depth: 3,
    entityTypes: ["requirement"],
    limit: 1,
  });
  assert.equal(env.stats.fullScans, 0);
  assert.deepEqual(
    page1.items.map((x) => x.id),
    ["req-other-rel"],
  );
  assert.deepEqual(page1.countsByType, { requirement: 2 });
  assert.equal(page1.truncated, true);
  assert.ok(page1.cursor);

  const page2 = await env.impact({
    id: "target",
    direction: "dependents",
    depth: 3,
    entityTypes: ["requirement"],
    limit: 1,
    cursor: page1.cursor,
  });
  const first = page2.items[0];
  assert.ok(first);
  assert.equal(page2.revision, page1.revision);
  assert.equal(first.id, "req-1");
  assert.equal(first.depth, 2);
  assert.equal(first.path.length, 2);
  assert.equal(page2.truncated, false);
  await assert.rejects(() => env.impact({ id: "secret-mid", direction: "dependents", depth: 2 }), /Unknown impact/);
}

async function testFiltersAndShortestPath(env: Awaited<ReturnType<typeof boot>>) {
  const filtered = await env.impact({
    id: "target",
    direction: "dependents",
    depth: 3,
    edgeTypes: ["code.depends_on"],
    entityTypes: ["requirement"],
  });
  assert.deepEqual(
    filtered.items.map((x) => x.id),
    ["req-1"],
  );
  const deps = await env.impact({ id: "target", direction: "dependencies", depth: 2 });
  assert.deepEqual(
    deps.items.map((x) => x.id),
    ["dep-out"],
  );
  env.reset();
  const shortest = await env.impact({ id: "target", to: "req-1", direction: "dependents" });
  const hit = shortest.items[0];
  assert.ok(hit);
  assert.equal(hit.id, "req-1");
  assert.equal(hit.depth, 2);
  assert.equal(env.stats.fullScans, 0);
}

async function testCursorExpiry(rows: Map<string, Justification>, env: Awaited<ReturnType<typeof boot>>) {
  const stale = await env.impact({
    id: "target",
    direction: "dependents",
    depth: 3,
    entityTypes: ["requirement"],
    limit: 1,
  });
  assert.ok(stale.cursor);
  addEdge(rows, "e6", "req-new", "mid-comp", "code.depends_on");
  addNode(rows, "req-new", "requirement");
  await assert.rejects(
    () =>
      env.impact({
        id: "target",
        direction: "dependents",
        depth: 3,
        entityTypes: ["requirement"],
        limit: 1,
        cursor: stale.cursor,
      }),
    /cursor expired/i,
  );
}

void describe("bounded graph.impact reads", () => {
  void it("avoids full scans and quadratic row reads on a large unrelated background", testBoundedEmptyResult);
  void it("preserves paths through allowed intermediate types, enforces ACL, and supports edgeTypes/to/cursor", async () => {
    const rows = seedAclGraph();
    const env = await boot(rows, ["file", "component", "requirement", "service"]);
    try {
      await testPaginationAndAcl(env);
      await testFiltersAndShortestPath(env);
      await testCursorExpiry(rows, env);
    } finally {
      await env.kernel.stop();
    }
  });
});
