import type { EntityCall } from "../test-support/entity-test-operations.ts";
import { type GraphRow, graphRow } from "../packages/contracts/graph/src/index.ts";
import { entityRegressionCalls, entityRegressionOps } from "../test-support/entity-regression-operations.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { graph, type Change, type Graph, type Page, type Query } from "../packages/contracts/graph/src/index.ts";
import type { Scope } from "../packages/contracts/graph/src/index.ts";
import { operations } from "../packages/contracts/operations/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createEntityAdr, entityAdr } from "../plugins/entity/adr/src/index.ts";
import { createEntityComponent, entityComponent } from "../plugins/entity/component/src/index.ts";
import { createEntityDiagram, entityDiagram } from "../plugins/entity/diagram/src/index.ts";
import { createEntityGlossaryTerm, entityGlossaryTerm } from "../plugins/entity/glossary-term/src/index.ts";
import { createEntityMilestone, entityMilestone } from "../plugins/entity/milestone/src/index.ts";
import { createEntityOpenQuestion, entityOpenQuestion } from "../plugins/entity/open-question/src/index.ts";
import { createEntityRequirement, entityRequirement } from "../plugins/entity/requirement/src/index.ts";
import { createEntityRule, entityRule } from "../plugins/entity/rule/src/index.ts";
import { createEntityService, entityService } from "../plugins/entity/service/src/index.ts";
import { createEntityTask, entityTask } from "../plugins/entity/task/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createTestHost } from "./dev-workspace-graph.ts";

type Row = { readonly kind: string; readonly value: GraphRow };
type Stats = { byIds: number; byType: number; fullScans: number };

function putRow(byId: Map<string, Row>, byType: Map<string, Map<string, Row>>, key: string, row: Row): void {
  byId.set(key, row);
  const t = row.kind === "node" ? row.value["entityType"] : undefined;
  if (typeof t !== "string") return;
  let bucket = byType.get(t);
  if (!bucket) {
    bucket = new Map<string, Row>();
    byType.set(t, bucket);
  }
  bucket.set(key, row);
}

function seedRows(byId: Map<string, Row>, byType: Map<string, Map<string, Row>>, files: number, edges: number): void {
  const body = "x".repeat(512);
  for (let i = 0; i < files; i++) {
    const id = `file-${String(i)}`;
    putRow(byId, byType, `node:${id}`, {
      kind: "node",
      value: { id, entityType: "file", title: id, path: `src/${id}.ts`, body, version: 1 },
    });
  }
  for (let i = 0; i < edges; i++) {
    const id = `edge-${String(i)}`;
    const fromId = `file-${String(i % files)}`;
    const toId = `file-${String((i + 1) % files)}`;
    putRow(byId, byType, `edge:${id}`, {
      kind: "edge",
      value: { id, relationType: "code.contains", fromId, toId, active: true, version: 1 },
    });
  }
}

function readEdges(byId: Map<string, Row>, id: string): Page {
  return {
    items: [...byId.values()].filter((r) => r.kind === "edge" && (r.value["fromId"] === id || r.value["toId"] === id)),
  };
}
function matchFields(row: Row, fields: NonNullable<Query["nodeFields"]>): boolean {
  const norm = (s: string, ic?: boolean) => (ic ? s.trim().toLowerCase() : s.trim());
  return fields.every((p) => {
    const raw = row.value[p.field];
    return typeof raw === "string" && norm(raw, p.ignoreCase) === norm(p.value, p.ignoreCase);
  });
}
function readNodes(byType: Map<string, Map<string, Row>>, q: Query): Page {
  const rows = [...(byType.get(q.nodeType ?? "")?.values() ?? [])];
  const items = q.nodeFields ? rows.filter((r) => matchFields(r, q.nodeFields ?? [])) : rows;
  return { items: items.slice(0, q.limit ?? 100) };
}
function readByQuery(byId: Map<string, Row>, byType: Map<string, Map<string, Row>>, stats: Stats, query: Query): Page {
  if (query.ids)
    return ((stats.byIds += 1), { items: query.ids.flatMap((id) => (byId.has(id) ? [byId.get(id)] : [])) });
  if (query.edgeEndpointId) return ((stats.byType += 1), readEdges(byId, query.edgeEndpointId));
  if (query.nodeType) return ((stats.byType += 1), readNodes(byType, query));
  stats.fullScans += 1;
  const [all, lim] = [[...byId.values()], query.limit ?? 200];
  return all.length > lim ? { items: all.slice(0, lim), cursor: "next" } : { items: all };
}

function makeIndexedGraph(fileCount: number, edgeCount: number) {
  const byId = new Map<string, Row>();
  const byType = new Map<string, Map<string, Row>>();
  const stats: Stats = { byIds: 0, byType: 0, fullScans: 0 };
  seedRows(byId, byType, fileCount, edgeCount);
  const apply = (_s: Scope, _r: string, changes: readonly Change[]) => {
    for (const c of changes) {
      const val = graphRow.parse(c.value);
      assert.ok(typeof val.id === "string");
      putRow(byId, byType, `${c.kind}:${val.id}`, { kind: c.kind, value: val });
    }
    return Promise.resolve({ outcome: "committed" as const });
  };
  const backend: Graph = {
    apply,
    read: (_s, query, sig) => (sig.throwIfAborted(), Promise.resolve(readByQuery(byId, byType, stats, query))),
  };
  return {
    stats,
    resetStats: () => Object.assign(stats, { byIds: 0, byType: 0, fullScans: 0 }),
    plugin: {
      manifest: { version: "0.1.0", id: "indexed-graph", requires: [], provides: [graph] },
      setup(ctx: { provide: (t: typeof graph, v: Graph) => void }): void {
        ctx.provide(graph, backend);
      },
    },
  };
}

const resolveScope = (c: { workspaceId: string; principal: { id: string }; revision: string }) => ({
  graphId: c.workspaceId,
  subject: c.principal.id,
  revision: c.revision,
});

const ENTITIES = [
  ["adr", entityAdr, () => createEntityAdr({ resolveScope })],
  ["task", entityTask, () => createEntityTask({ resolveScope })],
  ["diagram", entityDiagram, () => createEntityDiagram({ resolveScope })],
  ["component", entityComponent, () => createEntityComponent({ resolveScope })],
  ["service", entityService, () => createEntityService({ resolveScope })],
  ["milestone", entityMilestone, () => createEntityMilestone({ resolveScope })],
  ["rule", entityRule, () => createEntityRule({ resolveScope })],
  ["open-question", entityOpenQuestion, () => createEntityOpenQuestion({ resolveScope })],
  ["glossary-term", entityGlossaryTerm, () => createEntityGlossaryTerm({ resolveScope })],
  ["requirement", entityRequirement, () => createEntityRequirement({ resolveScope })],
] as const;

type Store = ReturnType<typeof makeIndexedGraph>;

async function boot() {
  const store = makeIndexedGraph(5000, 5000);
  const perms = ENTITIES.flatMap(([p]) => [`${p}.read`, `${p}.write`]);
  const host = createTestHost("alice", "scale-10k", perms);
  const kernel = createKernel({
    plugins: [
      store.plugin,
      ...ENTITIES.map(([, , make]) => make()),
      createOperations({
        validator: createContractValidator(),
        host,
        providers: ENTITIES.map(([p, token]) => ({ token, owner: p, prefix: p })),
      }),
    ],
    grants: {
      "indexed-graph": { read: [], provide: [graph] },
      ...Object.fromEntries(ENTITIES.map(([p, t]) => [`system.entity.${p}`, { read: [graph], provide: [t] }])),
      operations: { read: ENTITIES.map(([, t]) => t), provide: [operations] },
    },
  });
  await kernel.start();
  const call = entityRegressionCalls(kernel);
  return { kernel, call, store };
}

async function timed<T>(label: string, store: Store, fn: () => Promise<T>): Promise<T> {
  store.resetStats();
  const t0 = performance.now();
  const out = await fn();
  const ms = performance.now() - t0;
  assert.equal(store.stats.fullScans, 0, `${label} triggered full graph scan`);
  assert.ok(ms < 50, `${label} took ${ms.toFixed(1)}ms (>= 50ms)`);
  return out;
}

const REQ_BODY = [
  ["adr", { id: "adr-10k", title: "Fast writes", context: "8k rows", decision: "Use loadByIds" }, { title: "Fast v2" }],
  ["task", { id: "tsk-10k", title: "Fix loadSnapshot" }, { status: "in_progress" }],
  ["diagram", { id: "dgm-10k", title: "Flow", format: "mermaid", content: "graph TD;A-->B" }, { title: "Flow v2" }],
  ["milestone", { identifier: "MS-1", name: "M1" }, { criterion: "done" }],
  ["rule", { identifier: "R1", statement: "No scans", rationale: "Perf", status: "active" }, { statement: "Targeted" }],
  ["open-question", { identifier: "Q1", title: "Q1", context: "Perf", status: "open" }, { title: "Q1 v2" }],
  ["glossary-term", { identifier: "G1", name: "Graph", definition: "Store", status: "active" }, { name: "Graph v2" }],
  ["requirement", { identifier: "REQ1", statement: "Fast writes" }, { statement: "Fast v2" }],
] as const;

async function verifyWrites(call: EntityCall, store: Store): Promise<void> {
  const svc = await timed("service.create", store, () =>
    call(entityRegressionOps.create("service.create"), { requestId: "svc-1", name: "core" }),
  );
  const cmpData = {
    requestId: "cmp-1",
    title: "Engine",
    name: "engine",
    componentKind: "plugin",
    ownerId: svc.value.entity.id,
  };
  const cmp = await timed("component.create", store, () =>
    call(entityRegressionOps.create("component.create"), cmpData),
  );
  await timed("component.resolve", store, () =>
    call(entityRegressionOps.discard("component.resolve"), { name: "engine", ownerId: svc.value.entity.id }),
  );
  await timed("component.update", store, () =>
    call(entityRegressionOps.discard("component.update"), {
      requestId: "cmp-u1",
      id: cmp.value.entity.id,
      patch: { title: "Engine v2" },
    }),
  );
  for (const [prefix, data, patch] of REQ_BODY) {
    const created = await timed(`${prefix}.create`, store, () =>
      call(entityRegressionOps.create(`${prefix}.create`), { requestId: `${prefix}-c`, ...data }),
    );
    await timed(`${prefix}.update`, store, () =>
      call(entityRegressionOps.discard(`${prefix}.update`), {
        requestId: `${prefix}-u`,
        id: created.value.entity.id,
        patch,
      }),
    );
  }
}

async function verifyReads(call: EntityCall, store: Store): Promise<void> {
  const detailOps = ["adr.get", "task.get", "diagram.get", "component.get", "milestone.get"].map(
    entityRegressionOps.missing,
  );
  for (const op of detailOps) {
    assert.equal(await timed(`${op.name}(missing)`, store, () => call(op, { id: "no-such-id" })), null);
  }
  const searches = ["adr.search", "task.search", "diagram.search", "component.search", "milestone.search"];
  for (const name of searches) {
    const op = entityRegressionOps.discard(name);
    await timed(op.name, store, () => call(op, { query: "v2" }));
  }
  const diagramList = entityRegressionOps.list("diagram.list");
  await timed(diagramList.name, store, () => call(diagramList, {}));
}

async function verifyGuardsAndReads(call: EntityCall, store: Store): Promise<void> {
  const causeId = (
    await call(entityRegressionOps.create("requirement.create"), {
      requestId: "task-cause",
      identifier: "FR-TASK-CAUSE",
      statement: "Task fixture requirement",
    })
  ).value.entity.id;
  await timed("task.create(ext)", store, () =>
    call(entityRegressionOps.discard("task.create"), {
      causeId,
      requestId: "tk-ext",
      id: "tsk-ext",
      title: "GH",
      tracker: "gh",
      externalKey: "1",
    }),
  );
  store.resetStats();
  await assert.rejects(() =>
    call(entityRegressionOps.discard("adr.create"), {
      requestId: "dup",
      id: "file-0",
      title: "X",
      context: "C",
      decision: "D",
    }),
  );
  await assert.rejects(() =>
    call(entityRegressionOps.discard("task.create"), {
      causeId,
      requestId: "tk-dup",
      title: "GH2",
      tracker: "gh",
      externalKey: "1",
    }),
  );
  assert.equal(store.stats.fullScans, 0);
  await verifyReads(call, store);
}

void describe("entity scale regression (10k graph rows)", () => {
  void it("creates, updates, resolves, searches and rejects missing/colliding ids without full scans", async () => {
    const { kernel, call, store } = await boot();
    try {
      await verifyWrites(call, store);
      await verifyGuardsAndReads(call, store);
    } finally {
      await kernel.stop();
    }
  });
});
