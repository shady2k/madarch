import type { EntityCall } from "../test-support/entity-test-operations.ts";
import { type GraphRow } from "../packages/contracts/graph/src/index.ts";
import { entityRegressionCalls, entityRegressionOps } from "../test-support/entity-regression-operations.ts";
import { createEntityRequirement, entityRequirement } from "../plugins/entity/requirement/src/index.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { graph, graphStorage, type GraphStorage, GRAPH_EVENTS } from "../packages/contracts/graph/src/index.ts";
import type { Justification, Query, Scope } from "../packages/contracts/graph/src/index.ts";
import { operations } from "../packages/contracts/operations/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { createEntityAdr, entityAdr } from "../plugins/entity/adr/src/index.ts";
import { createEntityComponent, entityComponent } from "../plugins/entity/component/src/index.ts";
import { createEntityDiagram, entityDiagram } from "../plugins/entity/diagram/src/index.ts";
import { createEntityMilestone, entityMilestone } from "../plugins/entity/milestone/src/index.ts";
import { createEntityService, entityService } from "../plugins/entity/service/src/index.ts";
import { createEntityTask, entityTask } from "../plugins/entity/task/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createTestHost } from "./dev-workspace-graph.ts";

type Stats = { byIds: number; byType: number; byFields: number; byEdge: number; fullScans: number; rowsRead: number };
type Fact = { readonly kind: string; readonly value: GraphRow };

const T0 = "2026-01-01T00:00:00.000Z";
const norm = (s: string, ic?: boolean) => (ic ? s.trim().toLowerCase() : s.trim());
const zero = (): Stats => ({ byIds: 0, byType: 0, byFields: 0, byEdge: 0, fullScans: 0, rowsRead: 0 });
const sc = (c: { workspaceId: string; principal: { id: string }; revision: string }): Scope => ({
  graphId: c.workspaceId,
  subject: c.principal.id,
  revision: c.revision,
});
const ENT = [
  ["requirement", entityRequirement, () => createEntityRequirement({ resolveScope: sc })],
  ["adr", entityAdr, () => createEntityAdr({ resolveScope: sc })],
  ["task", entityTask, () => createEntityTask({ resolveScope: sc })],
  ["diagram", entityDiagram, () => createEntityDiagram({ resolveScope: sc })],
  ["component", entityComponent, () => createEntityComponent({ resolveScope: sc })],
  ["service", entityService, () => createEntityService({ resolveScope: sc })],
  ["milestone", entityMilestone, () => createEntityMilestone({ resolveScope: sc })],
] as const;

function makeNoise(rows: Map<string, Justification>): void {
  for (let i = 0; i < 500; i++) {
    const [id, toId, eid] = [`file-${String(i)}`, `file-${String((i + 1) % 500)}`, `edge-${String(i)}`];
    rows.set(`node:${id}`, {
      id: `node:${id}`,
      fact: { kind: "node", value: { id, entityType: "file" } },
      validFrom: T0,
    });
    const ef = { kind: "edge", value: { id: eid, relationType: "code.contains", fromId: id, toId, active: true } };
    rows.set(`edge:${eid}`, { id: `edge:${eid}`, fact: ef, validFrom: T0 });
  }
}

const matchFields = (j: Justification, type: string | undefined, nf: Query["nodeFields"]): boolean => {
  const f = j.fact as Fact;
  if (f.kind !== "node" || (type !== undefined && f.value["entityType"] !== type)) return false;
  return (nf ?? []).every((p) => {
    const v = f.value[p.field];
    return typeof v === "string" && norm(v, p.ignoreCase) === norm(p.value, p.ignoreCase);
  });
};
const pick = (m: Map<string, Justification>, ids: readonly string[]) =>
  ids.flatMap((id) => (m.has(id) ? [m.get(id) as Justification] : []));

function makeTx(rows: Map<string, Justification>, recs: Map<string, string>): GraphStorage["transaction"] {
  return async (_s, _sig, work) => {
    const p = new Map<string, Justification>();
    await work({
      getByIds: (ids) => Promise.resolve(ids.flatMap((i) => pick(p.has(i) ? p : rows, [i]))),
      upsert: (xs) => (xs.forEach((it) => p.set(it.id, it)), Promise.resolve()),
      receipt: (id) => Promise.resolve(recs.get(id)),
      record: (id, v) => (recs.set(id, v), Promise.resolve()),
    });
    for (const [k, v] of p) rows.set(k, v);
    return { outcome: "committed" };
  };
}

function makeStorage() {
  const [rows, recs, stats] = [new Map<string, Justification>(), new Map<string, string>(), zero()];
  makeNoise(rows);
  const tr = (xs: Justification[]) => ((stats.rowsRead += xs.length), xs);
  const hit = (ep: string | readonly string[]) => {
    const ids = new Set(typeof ep === "string" ? [ep] : ep);
    return (j: Justification) =>
      (j.fact as Fact).kind === "edge" &&
      (ids.has(String((j.fact as Fact).value["fromId"])) || ids.has(String((j.fact as Fact).value["toId"])));
  };
  const storage: GraphStorage = {
    transaction: makeTx(rows, recs),
    read: () => ((stats.fullScans += 1), Promise.resolve(tr([...rows.values()]))),
    getByIds: (_s, ids) => ((stats.byIds += 1), Promise.resolve(tr(pick(rows, ids)))),
    readEdges: (_s, ep) => ((stats.byEdge += 1), Promise.resolve(tr([...rows.values()].filter(hit(ep))))),
    readNodes: (_s, t, _g, nf) => (
      (stats[nf?.length ? "byFields" : "byType"] += 1),
      Promise.resolve(tr([...rows.values()].filter((j) => matchFields(j, t, nf))))
    ),
  };
  return { rows, stats, reset: () => Object.assign(stats, zero()), storage };
}

async function boot() {
  const st = makeStorage();
  const host = createTestHost(
    "alice",
    "target-reads",
    ENT.flatMap(([p]) => [`${p}.read`, `${p}.write`]),
  );
  const store = {
    manifest: { version: "0.1.0", id: "s", requires: [], provides: [graphStorage] },
    setup: (c: { provide: (t: typeof graphStorage, v: GraphStorage) => void }) => {
      c.provide(graphStorage, st.storage);
    },
  };
  const g = Object.fromEntries(ENT.map(([p, t]) => [`system.entity.${p}`, { read: [graph], provide: [t] }]));
  const kernel = createKernel({
    plugins: [
      store,
      createGraph(),
      ...ENT.map(([, , m]) => m()),
      createOperations({
        validator: createContractValidator(),
        host,
        providers: ENT.map(([p, token]) => ({ token, owner: p, prefix: p })),
      }),
    ],
    grants: {
      s: { read: [], provide: [graphStorage] },
      "system.graph": { read: [graphStorage], provide: [{ ...graph, extensions: GRAPH_EVENTS }] },
      ...g,
      operations: { read: ENT.map(([, t]) => t), provide: [operations] },
    },
  });
  await kernel.start();
  const call = entityRegressionCalls(kernel);
  return { kernel, call, st };
}

const createTask = entityRegressionOps.create("task.create");
const createRequirement = entityRegressionOps.create("requirement.create");
const updateTask = entityRegressionOps.discard("task.update");

async function seedCause(call: EntityCall) {
  const { value } = await call(createRequirement, {
    requestId: "task-cause",
    identifier: "FR-TASK-CAUSE",
    statement: "Task fixture requirement",
  });
  return value.entity.id;
}

async function seedLinks(call: EntityCall, cmp: string, ms: string): Promise<void> {
  const ln = (p: string, r: string, f: string, t: string, u = false) =>
    call(entityRegressionOps.discard(`${p}.relation.${u ? "unlink" : "link"}`), {
      requestId: `${r}-${f}-${t}-${u ? "u" : "l"}`,
      relationType: r,
      fromId: f,
      toId: t,
    });
  await ln("adr", "decides", "adr-1", "tsk-1");
  await ln("task", "implements", "tsk-1", cmp);
  await ln("diagram", "describes", "dgm-1", "adr-1");
  await ln("milestone", "blocks", ms, "tsk-1");
  await ln("adr", "blocks", "adr-1", "dgm-1");
  await ln("adr", "blocks", "adr-1", "dgm-1", true);
}

const seededAdr = {
  requestId: "a1",
  id: "adr-1",
  title: "A",
  context: "C",
  decision: "D",
};
const seededDiagram = {
  requestId: "d1",
  id: "dgm-1",
  title: "D",
  format: "mermaid",
  content: "graph TD;A",
};

async function seedGraph(call: EntityCall) {
  const idOf = (r: { value: { entity: { id: string } } }) => r.value.entity.id;
  const svc = idOf(await call(entityRegressionOps.create("service.create"), { requestId: "sv", name: "core" }));
  const cmp = idOf(
    await call(entityRegressionOps.create("component.create"), {
      requestId: "cm",
      title: "C",
      name: "c",
      componentKind: "plugin",
      ownerId: svc,
    }),
  );
  const ms = idOf(
    await call(entityRegressionOps.create("milestone.create"), { requestId: "ms", identifier: "MS-1", name: "M1" }),
  );
  await call(entityRegressionOps.create("adr.create"), seededAdr);
  const causeId = await seedCause(call);
  await call(createTask, {
    causeId,
    requestId: "t1",
    id: "tsk-1",
    title: "T",
    tracker: "GitHub",
    externalKey: "100",
  });
  await call(entityRegressionOps.create("diagram.create"), seededDiagram);
  await seedLinks(call, cmp, ms);
  return { cmp, ms };
}

function seedDups(rows: Map<string, Justification>): void {
  const base = {
    entityType: "task",
    status: "todo",
    priority: "medium",
    tags: [],
    version: 1,
    createdAt: T0,
    updatedAt: T0,
    updatedBy: "a",
  };
  for (const [id, tracker, externalKey] of [
    ["dup-a", "GitHub", "42"],
    ["dup-b", " github ", " 42 "],
  ] as const) {
    rows.set(`node:${id}`, {
      id: `node:${id}`,
      validFrom: T0,
      fact: { kind: "node", value: { ...base, id, title: id, tracker, externalKey } },
    });
  }
}

async function testExistingGet(): Promise<void> {
  const env = await boot();
  try {
    const { cmp, ms } = await seedGraph(env.call);
    const checks = [
      [entityRegressionOps.detail("adr.get"), "adr-1", 1, 1],
      [entityRegressionOps.detail("task.get"), "tsk-1", 1, 2],
      [entityRegressionOps.detail("diagram.get"), "dgm-1", 1, 0],
      [entityRegressionOps.detail("component.get"), cmp, 0, 2],
      [entityRegressionOps.detail("milestone.get"), ms, 1, 0],
    ] as const;
    for (const [op, id, o, i] of checks) {
      env.st.reset();
      const r = await env.call(op, { id });
      assert.deepEqual([r.entity.id, r.outgoing.length, r.incoming.length], [id, o, i], op.name);
      assert.deepEqual([env.st.stats.fullScans, env.st.stats.byEdge], [0, 1], op.name);
    }
  } finally {
    await env.kernel.stop();
  }
}

async function testDuplicateAndImport(): Promise<void> {
  const env = await boot();
  try {
    seedDups(env.st.rows);
    env.st.reset();
    await assert.rejects(() => env.call(updateTask, { requestId: "du", id: "dup-a", patch: { title: "New" } }));
    assert.deepEqual([env.st.stats.fullScans, env.st.stats.byFields], [0, 1]);
    const causeId = await seedCause(env.call);
    await env.call(createTask, { causeId, requestId: "tu", id: "u1", title: "U", tracker: "gh", externalKey: "u1" });
    await env.call(updateTask, { requestId: "tu2", id: "u1", patch: { title: "U2" } });
    env.st.reset();
    for (let i = 0; i < 30; i++) {
      const k = String(i);
      await env.call(createTask, {
        causeId,
        requestId: `imp-${k}`,
        title: `T${k}`,
        tracker: "gh",
        externalKey: `k-${k}`,
      });
    }
    assert.deepEqual([env.st.stats.fullScans, env.st.stats.byFields, env.st.stats.rowsRead], [0, 30, 0]);
    await assert.rejects(() =>
      env.call(createTask, { causeId, requestId: "d", title: "D", tracker: " GH ", externalKey: " k-10 " }),
    );
  } finally {
    await env.kernel.stop();
  }
}

void describe("targeted entity reads and task external-key checks", () => {
  void it("reads existing entities with incoming/outgoing relations without full scans", testExistingGet);
  void it("rejects title-only update on duplicate task keys and keeps bulk import linear", testDuplicateAndImport);
});
