import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  graph,
  graphStorage,
  GRAPH_EVENTS,
  type Graph,
  type GraphStorage,
  type Justification,
} from "../packages/contracts/graph/src/index.ts";
import type { OperationProvider } from "../packages/contracts/operations/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { atomicGraphStorage } from "../plugins/data/graph/src/atomic.ts";
import { createGraphOperations, graphOperations } from "../plugins/data/graph-operations/src/index.ts";
import { selectEndpointEdges, selectNodesByExactIds } from "../plugins/storage/graph/src/statements.ts";

const T0 = "2026-01-01T00:00:00.000Z";
const TARGET_FILE = "file-5bf97a9a94060f8d9e2e8cf63b7c18054d0ae15903dd7764de1ad50132441466";

type Fact = { readonly kind: string; readonly value: Record<string, unknown> };
type Stats = {
  fullScans: number;
  getByIds: number;
  nodeIdsReads: number;
  aliasReads: number;
  readEdges: number;
  rowsRead: number;
  edgeRowsRead: number;
  nodeRowsRead: number;
};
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
const zero = (): Stats => ({
  fullScans: 0,
  getByIds: 0,
  nodeIdsReads: 0,
  aliasReads: 0,
  readEdges: 0,
  rowsRead: 0,
  edgeRowsRead: 0,
  nodeRowsRead: 0,
});
const compareId = (a: string, b: string) => (a < b ? -1 : Number(a !== b));

function addNode(rows: Map<string, Justification>, id: string, entityType: string, key = `node:${id}`, version = 1) {
  rows.set(key, {
    id: key,
    fact: { kind: "node", value: { id, entityType, title: id, version } },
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

function indexEdgesByEndpoint(rows: Map<string, Justification>) {
  const index = new Map<string, Justification[]>();
  const add = (ep: unknown, row: Justification) => {
    if (typeof ep !== "string") return;
    const list = index.get(ep) ?? [];
    list.push(row);
    index.set(ep, list);
  };
  for (const row of rows.values()) {
    const f = row.fact as Fact;
    if (f.kind !== "edge") continue;
    add(f.value["fromId"], row);
    if (f.value["toId"] !== f.value["fromId"]) add(f.value["toId"], row);
  }
  for (const list of index.values()) list.sort((a, b) => compareId(a.id, b.id));
  return index;
}

function collectBatchEdgeRows(
  index: ReadonlyMap<string, readonly Justification[]>,
  endpointIds: string | readonly string[],
  rows: Map<string, Justification>,
): Justification[] {
  const ids = typeof endpointIds === "string" ? [endpointIds] : endpointIds;
  const candidateEdgeIds = new Set<string>();
  for (const id of ids) {
    for (const row of index.get(id) ?? []) {
      const f = row.fact as Fact;
      if (f.kind === "edge" && typeof f.value["id"] === "string") candidateEdgeIds.add(f.value["id"]);
    }
  }
  return [...rows.values()]
    .filter((row) => {
      const f = row.fact as Fact;
      return f.kind === "edge" && typeof f.value["id"] === "string" && candidateEdgeIds.has(f.value["id"]);
    })
    .sort((a, b) => compareId(a.id, b.id));
}

function slicePage(list: readonly Justification[], page?: { readonly limit: number; readonly afterId?: string }) {
  const afterId = page?.afterId;
  const filtered = afterId !== undefined ? list.filter((row) => row.id > afterId) : list;
  return page ? filtered.slice(0, page.limit) : [...filtered];
}

function matchNodesByIds(
  rows: Map<string, Justification>,
  nodeIds: readonly string[],
  page?: { readonly limit: number; readonly afterId?: string },
) {
  const wanted = new Set(nodeIds);
  const all = [...rows.values()]
    .filter((r) => {
      const f = r.fact as Fact;
      return f.kind === "node" && typeof f.value["id"] === "string" && wanted.has(f.value["id"]);
    })
    .sort((a, b) => compareId(a.id, b.id));
  return slicePage(all, page);
}

function matchNodesByFields(
  rows: Map<string, Justification>,
  type: string | undefined,
  fields?: readonly { readonly field: string; readonly value: string }[],
) {
  return [...rows.values()].filter((r) => {
    const f = r.fact as Fact;
    if (f.kind !== "node") return false;
    if (type !== undefined && f.value["entityType"] !== type) return false;
    return (fields ?? []).every((p) => f.value[p.field] === p.value);
  });
}

function makeStorage(
  rows: Map<string, Justification>,
  stats: Stats,
  options?: { readonly ignoreEdgePage?: boolean; readonly disableNodeIds?: boolean },
): GraphStorage {
  let [cachedSize, edgeIndex] = [-1, new Map<string, Justification[]>()];
  const getIndex = () =>
    rows.size !== cachedSize ? ((cachedSize = rows.size), (edgeIndex = indexEdgesByEndpoint(rows))) : edgeIndex;
  const track = (xs: Justification[], kind: "edge" | "node" | "other") => {
    stats.rowsRead += xs.length;
    if (kind === "edge") stats.edgeRowsRead += xs.length;
    if (kind === "node") stats.nodeRowsRead += xs.length;
    return Promise.resolve(xs);
  };
  return {
    ...(options?.disableNodeIds ? {} : { supportsNodeIds: true as const }),
    transaction: () => Promise.resolve({ outcome: "committed" }),
    read: () => ((stats.fullScans += 1), track([...rows.values()], "other")),
    getByIds: (_s, ids) => {
      stats.getByIds += 1;
      return track(
        ids.flatMap((id) => (rows.has(id) ? [rows.get(id) as Justification] : [])),
        "node",
      );
    },
    readEdges: (_s, eps, _sig, page) => {
      stats.readEdges += 1;
      const list = collectBatchEdgeRows(getIndex(), eps, rows);
      return track(options?.ignoreEdgePage ? list : slicePage(list, page), "edge");
    },
    readNodes: (_s, type, _sig, fields, page) => {
      if (page?.nodeIds !== undefined) {
        stats.nodeIdsReads += 1;
        return track(matchNodesByIds(rows, page.nodeIds, page), "node");
      }
      stats.aliasReads += 1;
      return track(matchNodesByFields(rows, type, fields), "node");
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

async function boot(
  rows: Map<string, Justification>,
  allowedTypes: readonly string[],
  options?: { readonly ignoreEdgePage?: boolean; readonly disableNodeIds?: boolean },
) {
  const stats = zero();
  let provider!: OperationProvider;
  const kernel = createTestKernel(makeStorage(rows, stats, options), (p) => {
    provider = p;
  });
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

function seedHubGraph(fanIn: number, middleType = "file", withDepth2Requirement = false) {
  const rows = new Map<string, Justification>();
  addNode(rows, "hub", "file");
  for (let i = 0; i < fanIn; i++) {
    const id = `mid-${String(i).padStart(5, "0")}`;
    addNode(rows, id, middleType);
    addEdge(rows, `e-hub-${String(i).padStart(5, "0")}`, id, "hub", "code.depends_on");
  }
  if (withDepth2Requirement) {
    addNode(rows, "req-deep", "requirement");
    addEdge(rows, "e-deep", "req-deep", "mid-00550", "code.depends_on");
  }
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
    assert.equal(env.stats.aliasReads, 0);
    assert.ok(env.stats.rowsRead <= 15, `expected bounded rowsRead, got ${String(env.stats.rowsRead)}`);
  } finally {
    await env.kernel.stop();
  }
}

async function testHighDegreeHubKeyset() {
  const rows = seedHubGraph(1500);
  const env = await boot(rows, ["file", "requirement", "adr"]);
  try {
    const res = await env.impact({
      id: "hub",
      direction: "dependents",
      depth: 1,
      entityTypes: ["requirement", "adr"],
    });
    assert.deepEqual(res.items, []);
    assert.equal(res.truncated, false);
    assert.equal(env.stats.fullScans, 0);
    assert.equal(env.stats.aliasReads, 0);
    assert.ok(env.stats.edgeRowsRead <= 1505, `expected linear edge reads, got ${String(env.stats.edgeRowsRead)}`);
    assert.equal(env.stats.nodeRowsRead, 1501);
  } finally {
    await env.kernel.stop();
  }
}

async function testWideFrontierDepth2Batched() {
  const rows = seedHubGraph(600, "component", true);
  const env = await boot(rows, ["file", "component", "requirement"]);
  try {
    const res = await env.impact({
      id: "hub",
      direction: "dependents",
      depth: 2,
      entityTypes: ["requirement"],
    });
    assert.deepEqual(
      res.items.map((x) => x.id),
      ["req-deep"],
    );
    assert.equal(res.items[0]?.depth, 2);
    assert.equal(env.stats.fullScans, 0);
    assert.equal(env.stats.aliasReads, 0);
    assert.ok(env.stats.readEdges <= 6, `expected batched readEdges calls, got ${String(env.stats.readEdges)}`);
    assert.ok(env.stats.edgeRowsRead <= 1250, `expected linear edge reads, got ${String(env.stats.edgeRowsRead)}`);
    assert.ok(env.stats.nodeRowsRead <= 605, `expected chunked node reads, got ${String(env.stats.nodeRowsRead)}`);
  } finally {
    await env.kernel.stop();
  }
}

async function testWideClosedFrontierNoAliasLookup() {
  const rows = seedHubGraph(600, "secret", false);
  const env = await boot(rows, ["file", "requirement", "adr"]);
  try {
    const res = await env.impact({
      id: "hub",
      direction: "dependents",
      depth: 3,
      entityTypes: ["requirement", "adr"],
    });
    assert.deepEqual(res.items, []);
    assert.equal(res.truncated, false);
    assert.equal(env.stats.fullScans, 0);
    assert.equal(env.stats.aliasReads, 0, "ACL-closed neighbors must never trigger id/key/identifier lookups");
    assert.equal(env.stats.readEdges, 2, "must not expand ACL-closed neighbors on depth >= 2");
  } finally {
    await env.kernel.stop();
  }
}

async function testArbitraryJustificationKeyAndExactId() {
  const rows = new Map<string, Justification>();
  addNode(rows, "a", "service", "support-a");
  addNode(rows, "b", "module", "support-b", 1);
  addNode(rows, "b", "module", "support-b-v2", 2);
  addNode(rows, " b ", "module", "support-b-space", 1);
  addNode(rows, "c", "service", "support-c");
  addNode(rows, "x", "service", "support-x");
  addEdge(rows, "ab", "a", "b", "uses");
  addEdge(rows, "bc", "b", "c", "uses");
  addEdge(rows, "bx", " b ", "x", "uses");

  const env = await boot(rows, ["service", "module"]);
  try {
    const res = await env.impact({ id: "a", to: "c" });
    assert.deepEqual(res.items[0]?.path, [
      { from: "a", relation: "uses", to: "b", reversed: false },
      { from: "b", relation: "uses", to: "c", reversed: false },
    ]);
    assert.equal(env.stats.fullScans, 0);
    const spaceCheck = await env.impact({ id: "a", to: "x" });
    assert.deepEqual(spaceCheck.items, []);
  } finally {
    await env.kernel.stop();
  }

  const denied = await boot(rows, ["service"]);
  try {
    const res = await denied.impact({ id: "a", to: "c" });
    assert.deepEqual(res.items, []);
  } finally {
    await denied.kernel.stop();
  }
}

async function testLegacyEdgeReaderFallback() {
  const rows = seedHubGraph(600, "component", true);
  const env = await boot(rows, ["file", "component", "requirement"], { ignoreEdgePage: true, disableNodeIds: true });
  try {
    const res = await env.impact({
      id: "hub",
      direction: "dependents",
      depth: 2,
      entityTypes: ["requirement"],
    });
    assert.deepEqual(
      res.items.map((x) => x.id),
      ["req-deep"],
    );
  } finally {
    await env.kernel.stop();
  }
}

function testSqlStatements() {
  const plain = selectEndpointEdges(false, false);
  assert.ok(plain.includes("WITH candidate_edges AS") && plain.includes("ANY($2::text[])") && !plain.includes("LIMIT"));
  const pagedEdges = selectEndpointEdges(true, true);
  assert.equal(pagedEdges.split("AND endpoint_edges.id > $3").length - 1, 1);
  assert.ok(pagedEdges.includes("LIMIT $4"));
  const exactNodes = selectNodesByExactIds(true, true);
  assert.ok(exactNodes.includes("left(btrim(fact #>> '{value,id}'), 128) = ANY($2::text[])"));
  assert.ok(exactNodes.includes("(fact #>> '{value,id}') = ANY($3::text[])"));
  assert.ok(exactNodes.includes("AND id > $4") && exactNodes.includes("LIMIT $5"));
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

async function bootGraphApi(rows: Map<string, Justification>) {
  let graphApi!: Graph;
  const kernel = createKernel({
    plugins: [
      {
        manifest: { version: "0.1.0", id: "s", requires: [], provides: [graphStorage] },
        setup: (c) => {
          c.provide(graphStorage, makeStorage(rows, zero()));
        },
      },
      createGraph(),
      {
        manifest: { version: "0.1.0", id: "c", requires: [graph], provides: [] },
        setup: (c) => {
          graphApi = c.get(graph) as Graph;
        },
      },
    ],
    grants: {
      s: { read: [], provide: [graphStorage] },
      "system.graph": { read: [graphStorage], provide: [{ ...graph, extensions: GRAPH_EVENTS }] },
      c: { read: [graph], provide: [] },
    },
  });
  await kernel.start();
  return { kernel, graphApi };
}

async function testOverlayExcludedByNodeIds() {
  const rows = new Map<string, Justification>();
  rows.set("overlay:ov1", {
    id: "overlay:ov1",
    fact: { kind: "overlay", value: { id: "ov1", entityType: "service" } },
    validFrom: T0,
  });
  addNode(rows, "n1", "service");
  const { kernel, graphApi } = await bootGraphApi(rows);
  try {
    const scope = { graphId: "w1", subject: "u1", revision: "r1" };
    const sig = new AbortController().signal;
    const byId = await graphApi.read(scope, { ids: ["overlay:ov1"], includeJustifications: true }, sig);
    assert.equal(byId.items.length, 1);
    const empty = await graphApi.read(scope, { ids: ["overlay:ov1"], nodeIds: [], includeJustifications: true }, sig);
    assert.deepEqual(empty.items, []);
    const nonEmpty = await graphApi.read(
      scope,
      { ids: ["overlay:ov1"], nodeIds: ["n1"], includeJustifications: true },
      sig,
    );
    assert.deepEqual(nonEmpty.items, []);
  } finally {
    await kernel.stop();
  }
}

function seedEdgeVersionRows() {
  const rows = new Map<string, Justification>();
  for (const id of ["a", "b", "c"]) addNode(rows, id, "service");
  const put = (key: string, id: string, fromId: string, version: number, active: boolean, validFrom = T0) => {
    rows.set(key, {
      id: key,
      fact: { kind: "edge", value: { id, fromId, toId: "b", relationType: "uses", version, active } },
      validFrom,
    });
  };
  put("support-e-1", "e1", "a", 1, true);
  put("support-e-2", "e1", "c", 2, true);
  return { rows, put };
}

async function testEdgeVersionResolution() {
  const { rows, put } = seedEdgeVersionRows();
  const env = await boot(rows, ["service"]);
  try {
    assert.deepEqual((await env.impact({ id: "a", direction: "dependencies", depth: 1 })).items, []);
    assert.deepEqual(
      (await env.impact({ id: "c", direction: "dependencies", depth: 1 })).items.map((x) => x.id),
      ["b"],
    );
    put("support-f-1", "ef", "a", 1, true);
    put("support-f-2", "ef", "c", 2, true, "2099-01-01T00:00:00.000Z");
    assert.deepEqual(
      (await env.impact({ id: "a", direction: "dependencies", depth: 1 })).items.map((x) => x.id),
      ["b"],
    );
    put("support-f-3", "ef", "a", 3, false);
    assert.deepEqual((await env.impact({ id: "a", direction: "dependencies", depth: 1 })).items, []);
  } finally {
    await env.kernel.stop();
  }
}

async function bootMemOnlyGraph(rows: Map<string, Justification>) {
  const memOnly: GraphStorage = {
    transaction: () => Promise.resolve({ outcome: "committed" }),
    read: () => Promise.resolve([...rows.values()]),
  };
  let graphApi!: Graph;
  const kernel = createKernel({
    plugins: [
      {
        manifest: { version: "0.1.0", id: "s", requires: [], provides: [graphStorage] },
        setup: (c) => {
          c.provide(graphStorage, memOnly);
        },
      },
      createGraph(),
      {
        manifest: { version: "0.1.0", id: "c", requires: [graph], provides: [] },
        setup: (c) => {
          graphApi = c.get(graph) as Graph;
        },
      },
    ],
    grants: {
      s: { read: [], provide: [graphStorage] },
      "system.graph": { read: [graphStorage], provide: [{ ...graph, extensions: GRAPH_EVENTS }] },
      c: { read: [graph], provide: [] },
    },
  });
  await kernel.start();
  return { kernel, graphApi };
}

async function assertCursorModeIsolation(graphApi: Graph) {
  const scope = { graphId: "w1", subject: "u1", revision: "r1" };
  const sig = new AbortController().signal;
  const single = await graphApi.read(scope, { edgeEndpointId: "a", limit: 1, includeJustifications: true }, sig);
  const singleCursor = single.cursor;
  if (singleCursor !== undefined) {
    await assert.rejects(
      () => graphApi.read(scope, { edgeEndpointIds: ["a"], limit: 1, cursor: singleCursor }, sig),
      /Invalid cursor/,
    );
  }
  const batch = await graphApi.read(scope, { edgeEndpointIds: ["a"], limit: 1, includeJustifications: true }, sig);
  const batchCursor = batch.cursor;
  assert.ok(batchCursor !== undefined);
  await assert.rejects(
    () => graphApi.read(scope, { edgeEndpointId: "a", limit: 1, cursor: batchCursor }, sig),
    /Invalid cursor/,
  );
  await assert.rejects(() => graphApi.read(scope, { edgeEndpointIds: ["a"], ids: ["support-e-1"] }, sig), /Incomp/);
  await assert.rejects(() => graphApi.read(scope, { edgeEndpointIds: ["a"], idPrefix: "support-" }, sig), /Incomp/);
}

async function testNoReadEdgesFallbackAndModeIsolation() {
  const { rows } = seedEdgeVersionRows();
  addEdge(rows, "xy", "x", "y", "uses");
  const { kernel, graphApi } = await bootMemOnlyGraph(rows);
  try {
    const scope = { graphId: "w1", subject: "u1", revision: "r1" };
    const sig = new AbortController().signal;
    assert.deepEqual((await graphApi.read(scope, { edgeEndpointIds: [] }, sig)).items, []);
    assert.deepEqual((await graphApi.read(scope, { edgeEndpointIds: ["z"] }, sig)).items, []);
    const onlyA = await graphApi.read(scope, { edgeEndpointIds: ["a"], includeJustifications: true }, sig);
    assert.deepEqual(onlyA.items.map((r) => (r as Justification).id).sort(), ["support-e-1", "support-e-2"]);
    await assertCursorModeIsolation(graphApi);
  } finally {
    await kernel.stop();
  }
}

function makeTxEdgeStorage(rows: Map<string, Justification>): GraphStorage {
  const list = () => Promise.resolve([...rows.values()]);
  return {
    transaction: async (_s, _sig, work) => {
      await work({
        read: list,
        readEdges: (ep) =>
          list().then((xs) =>
            xs.filter((r) => [(r.fact as Fact).value["fromId"], (r.fact as Fact).value["toId"]].includes(ep)),
          ) as Promise<readonly Justification[]>,
        getByIds: () => Promise.resolve([]),
        upsert: () => Promise.resolve(),
        receipt: () => Promise.resolve(undefined),
        record: () => Promise.resolve(),
      });
      return { outcome: "committed" };
    },
    read: list,
    readEdges: (_s, ep) => {
      const ids = new Set(typeof ep === "string" ? [ep] : ep);
      return list().then((xs) =>
        xs.filter((r) => {
          const v = (r.fact as Fact).value;
          return ids.has(String(v["fromId"])) || ids.has(String(v["toId"]));
        }),
      );
    },
  };
}

async function testAtomicTxBatchEdgeVersions() {
  const { rows } = seedEdgeVersionRows();
  addEdge(rows, "xy", "x", "y", "uses");
  const { storage: wrapped, atomic } = atomicGraphStorage(makeTxEdgeStorage(rows));
  const scope = { graphId: "w1", subject: "u1", revision: "r1" };
  const sig = new AbortController().signal;
  await atomic(scope, sig, async () => {
    const inside = await wrapped.readEdges?.(scope, ["a"], sig);
    assert.deepEqual(inside?.map((r) => r.id).sort(), ["support-e-1", "support-e-2"]);
  });
}

void describe("bounded graph.impact reads", () => {
  void it("avoids full scans and quadratic row reads on a large unrelated background", testBoundedEmptyResult);
  void it("pages high-degree hub edges with keyset without quadratic re-reads", testHighDegreeHubKeyset);
  void it("batches wide frontier edge reads instead of N+1 per-node queries", testWideFrontierDepth2Batched);
  void it("skips alias lookups and expansion for ACL-closed wide frontiers", testWideClosedFrontierNoAliasLookup);
  void it(
    "resolves arbitrary justification keys and exact whitespace-sensitive IDs",
    testArbitraryJustificationKeyAndExactId,
  );
  void it("falls back cleanly when storage lacks nodeIds or ignores edge pagination", testLegacyEdgeReaderFallback);
  void it("folds all visible edge versions before endpoint filtering", testEdgeVersionResolution);
  void it(
    "enforces fallback filtering, cursor mode separation, and incompatible flags without readEdges",
    testNoReadEdgesFallbackAndModeIsolation,
  );
  void it(
    "returns all candidate edge versions for batch readEdges inside atomic transactions",
    testAtomicTxBatchEdgeVersions,
  );
  void it("excludes overlays when Query.nodeIds is set", testOverlayExcludedByNodeIds);
  void it("builds parameterized ANY + keyset SQL for edges and exact nodeIds", testSqlStatements);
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
