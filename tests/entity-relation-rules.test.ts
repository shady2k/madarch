import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { graph } from "../packages/contracts/graph/src/index.ts";
import { operations, type Operations } from "../packages/contracts/operations/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createEntityAdr, entityAdr } from "../plugins/entity/adr/src/index.ts";
import { createEntityComponent, entityComponent } from "../plugins/entity/component/src/index.ts";
import { createEntityDatabase, entityDatabase } from "../plugins/entity/database/src/index.ts";
import { createEntityDiagram, entityDiagram } from "../plugins/entity/diagram/src/index.ts";
import { createEntityDirectory, entityDirectory } from "../plugins/entity/directory/src/index.ts";
import { createEntityEnvironment, entityEnvironment } from "../plugins/entity/environment/src/index.ts";
import { createEntityFile, entityFile } from "../plugins/entity/file/src/index.ts";
import { createEntityModule, entityModule } from "../plugins/entity/module/src/index.ts";
import { createEntityPerson, entityPerson } from "../plugins/entity/person/src/index.ts";
import { createEntityRepository, entityRepository } from "../plugins/entity/repository/src/index.ts";
import { createEntityService, entityService } from "../plugins/entity/service/src/index.ts";
import { createEntitySymbol, entitySymbol } from "../plugins/entity/symbol/src/index.ts";
import { createEntityTable, entityTable } from "../plugins/entity/table/src/index.ts";
import { createEntityTask, entityTask } from "../plugins/entity/task/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createMemoryGraph, createTestHost } from "./dev-workspace-graph.ts";
const ENTITIES = [
  ["task", entityTask, createEntityTask],
  ["adr", entityAdr, createEntityAdr],
  ["diagram", entityDiagram, createEntityDiagram],
  ["component", entityComponent, createEntityComponent],
  ["service", entityService, createEntityService],
  ["person", entityPerson, createEntityPerson],
  ["repository", entityRepository, createEntityRepository],
  ["directory", entityDirectory, createEntityDirectory],
  ["file", entityFile, createEntityFile],
  ["module", entityModule, createEntityModule],
  ["symbol", entitySymbol, createEntitySymbol],
  ["database", entityDatabase, createEntityDatabase],
  ["table", entityTable, createEntityTable],
  ["environment", entityEnvironment, createEntityEnvironment],
] as const;
type WriteEntity = { outcome: string; value?: { entity: { id: string } } };
type WriteLink = {
  outcome: string;
  value?: { relation: { id: string; version: number; active: boolean }; unchanged?: boolean };
};
const PERMS = ENTITIES.flatMap(([p]) => [`${p}.read`, `${p}.write`]);
const resolveScope = (ctx: { workspaceId: string; principal: { id: string }; revision: string }) => ({
  graphId: ctx.workspaceId,
  subject: ctx.principal.id,
  revision: ctx.revision,
});
function buildGrants(): Record<
  string,
  { read: Plugin["manifest"]["provides"]; provide: Plugin["manifest"]["provides"] }
> {
  const entries: Array<
    readonly [string, { read: Plugin["manifest"]["provides"]; provide: Plugin["manifest"]["provides"] }]
  > = [
    ["memory-graph", { read: [], provide: [graph] }],
    ...ENTITIES.map(([p, token]) => [`system.entity.${p}`, { read: [graph], provide: [token] }] as const),
    ["operations", { read: ENTITIES.map(([, token]) => token), provide: [operations] }],
  ];
  return Object.fromEntries(entries);
}
function makeHelpers(call: <T>(name: string, input: unknown) => Promise<T>) {
  let seq = 0;
  const req = () => `r-${String(++seq)}`;
  const create = async (prefix: string, body: Record<string, unknown>) => {
    const res = await call<WriteEntity>(`${prefix}.create`, { requestId: req(), ...body });
    assert.equal(res.outcome, "committed");
    assert.ok(res.value);
    return res.value.entity.id;
  };
  const link = (prefix: string, relationType: string, fromId: string, toId: string, note?: string) =>
    call<WriteLink>(`${prefix}.relation.link`, {
      requestId: req(),
      relationType,
      fromId,
      toId,
      ...(note === undefined ? {} : { note }),
    });
  const unlink = (prefix: string, relationType: string, fromId: string, toId: string) =>
    call<WriteLink>(`${prefix}.relation.unlink`, { requestId: req(), relationType, fromId, toId });
  return { create, link, unlink };
}
async function boot() {
  const graphHarness = createMemoryGraph();
  const host = createTestHost("alice", "graph-rel-rules", PERMS);
  let tick = 10;
  const now = () => `2026-12-20T05:00:${String(tick++).padStart(2, "0")}.000Z`;
  const kernel = createKernel({
    plugins: [
      graphHarness.plugin,
      ...ENTITIES.map(([, , create]) => create({ resolveScope, now })),
      createOperations({
        validator: createContractValidator(),
        host,
        providers: ENTITIES.map(([p, token]) => ({ token, owner: p, prefix: p })),
      }),
    ],
    grants: buildGrants(),
  });
  await kernel.start();
  const call = <T>(name: string, input: unknown) =>
    kernel.use(operations, (ops: Operations) => ops.invoke(name, input)) as Promise<T>;
  return { kernel, call, ...makeHelpers(call) };
}
async function seedCore(env: Awaited<ReturnType<typeof boot>>) {
  const svc = await env.create("service", { name: "core" });
  const task = await env.create("task", { id: "tsk-1", title: "Task" });
  const adr = await env.create("adr", { id: "adr-1", title: "ADR", context: "C", decision: "D" });
  const comp = await env.create("component", { title: "Comp", name: "comp", componentKind: "plugin", ownerId: svc });
  const diagram = await env.create("diagram", { id: "dgm-1", title: "Dgm", format: "mermaid", content: "A-->B" });
  return { svc, task, adr, comp, diagram };
}
async function seedWaveOne(env: Awaited<ReturnType<typeof boot>>) {
  const repo = await env.create("repository", { name: "repo" });
  const dir = await env.create("directory", { path: "src", ownerId: repo });
  const file = await env.create("file", { path: "src/a.ts", ownerId: repo });
  const mod = await env.create("module", { name: "mod" });
  const sym = await env.create("symbol", { name: "fn", ownerId: file });
  const db = await env.create("database", { name: "db", migrations: "", ownerId: repo });
  const table = await env.create("table", { name: "tbl", ownerId: db });
  const envNode = await env.create("environment", { name: "stand", type: "staging" });
  return { repo, dir, file, mod, sym, db, table, envNode };
}
async function assertCoreGuards(): Promise<void> {
  const env = await boot();
  try {
    const c = await seedCore(env);
    for (const rel of ["implements", "blocks", "decides", "describes", "depends_on"]) {
      await assert.rejects(() => env.link("task", rel, c.adr, c.comp), /Operation failed/);
    }
    await assert.rejects(() => env.link("task", "implements", c.comp, c.task), /Operation failed/);
    await assert.rejects(() => env.link("task", "decides", c.task, c.comp), /Operation failed/);
    await assert.rejects(() => env.link("task", "describes", c.task, c.comp), /Operation failed/);
    await assert.rejects(() => env.link("task", "blocks", c.task, c.task), /Operation failed/);
    await assert.rejects(() => env.link("task", "depends_on", c.task, "missing"), /Operation failed/);
    await assert.rejects(() => env.link("adr", "implements", c.adr, c.comp), /Operation failed/);
    await assert.rejects(() => env.link("diagram", "decides", c.diagram, c.comp), /Operation failed/);
    await assert.rejects(() => env.link("component", "describes", c.comp, c.task), /Operation failed/);
    await assert.rejects(() => env.link("component", "container.contains-component", c.svc, c.comp));
    await assert.rejects(() => env.link("service", "container.contains-component", c.svc, c.comp));
  } finally {
    await env.kernel.stop();
  }
}

async function assertValidAndUnlink(): Promise<void> {
  const env = await boot();
  try {
    const c = await seedCore(env);
    const first = await env.link("adr", "decides", c.adr, c.task, "initial");
    assert.ok(first.value);
    assert.equal(first.value.relation.id, `decides:${c.adr}:${c.task}`);
    assert.equal(first.value.relation.version, 1);
    const repeat = await env.link("adr", "decides", c.adr, c.task, "initial");
    assert.ok(repeat.value);
    assert.equal(repeat.value.unchanged, true);
    assert.equal(repeat.value.relation.version, 1);
    await assert.rejects(() => env.unlink("task", "decides", c.adr, c.comp), /Operation failed/);
    await assert.rejects(() => env.unlink("task", "implements", c.comp, c.task), /Operation failed/);
    const retracted = await env.unlink("adr", "decides", c.adr, c.task);
    assert.equal(retracted.value?.relation.active, false);
    const impl = await env.link("task", "implements", c.task, c.comp);
    assert.equal(impl.value?.relation.id, `implements:${c.task}:${c.comp}`);
  } finally {
    await env.kernel.stop();
  }
}

async function assertWaveOneGuards(): Promise<void> {
  const env = await boot();
  try {
    const w = await seedWaveOne(env);
    await assert.rejects(() => env.link("repository", "code.file-repository", w.file, w.repo));
    await assert.rejects(() => env.link("repository", "code.directory-repository", w.dir, w.repo));
    await assert.rejects(() => env.link("repository", "code.database-repository", w.db, w.repo));
    await assert.rejects(() => env.link("database", "code.table-database", w.table, w.db));
    await assert.rejects(() => env.link("file", "code.symbol-file", w.sym, w.file));
    await assert.rejects(() => env.link("environment", "deployedTo", w.dir, w.envNode));
    await assert.rejects(() => env.link("file", "code.contains", w.file, w.dir));
    await assert.rejects(() => env.link("file", "code.writes-table", w.table, w.file));
    await assert.rejects(() => env.link("module", "code.module-folder", w.mod, w.file));
    await assert.rejects(() => env.link("module", "code.module-folder", w.dir, w.file));
    await assert.rejects(() => env.link("table", "code.reads-table", w.file, w.table));
    assert.equal((await env.link("table", "code.reads-table", w.sym, w.table)).outcome, "committed");
    assert.equal((await env.link("table", "code.writes-table", w.file, w.table)).outcome, "committed");
  } finally {
    await env.kernel.stop();
  }
}

async function assertImplementedBy(): Promise<void> {
  const env = await boot();
  try {
    const svc = await env.create("service", { name: "core" });
    const comp = await env.create("component", { title: "Comp", componentKind: "plugin", ownerId: svc });
    const mod = await env.create("module", { name: "mod" });
    const rel = "component.implemented-by";
    const first = await env.link("component", rel, comp, mod);
    assert.ok(first.value);
    const { id } = first.value.relation;
    const repeat = await env.link("module", rel, comp, mod);
    assert.ok(repeat.value);
    assert.equal(repeat.value.unchanged, true);
    assert.equal(repeat.value.relation.id, id);
    const c = await env.call<{ outgoing: { id: string }[] }>("component.get", { id: comp });
    const m = await env.call<{ incoming: { id: string }[] }>("module.get", { id: mod });
    assert.equal(c.outgoing.length, 1);
    assert.equal(c.outgoing[0]?.id, id);
    assert.equal(m.incoming.length, 1);
    assert.equal(m.incoming[0]?.id, id);
    await assert.rejects(() => env.link("component", rel, comp, svc), /Operation failed/);
    await assert.rejects(() => env.link("module", rel, svc, mod), /Operation failed/);
    await assert.rejects(() => env.link("component", rel, mod, comp), /Operation failed/);
    await assert.rejects(() => env.link("module", rel, mod, comp), /Operation failed/);
    assert.equal((await env.unlink("module", rel, comp, mod)).value?.relation.active, false);
  } finally {
    await env.kernel.stop();
  }
}

async function assertOwnerNavigation(): Promise<void> {
  const env = await boot();
  try {
    const { comp } = await seedCore(env);
    const person = await env.create("person", { uid: "maintainer", name: "Maintainer" });
    type Edge = { fromId: string; toId: string; relationType: string };
    type Get = { incoming: Edge[]; outgoing: Edge[] };
    const inbound = async () => (await env.call<Get>("component.get", { id: comp })).incoming;
    assert.equal(
      (await inbound()).some((e) => e.relationType === "owns"),
      false,
    );
    for (const relationType of ["owns", "authored"]) {
      await env.link("person", relationType, person, comp);
      assert.ok((await inbound()).some((e) => e.relationType === relationType && e.fromId === person));
      const { outgoing } = await env.call<Get>("person.get", { id: person });
      assert.ok(outgoing.some((e) => e.relationType === relationType && e.toId === comp));
    }
  } finally {
    await env.kernel.stop();
  }
}
void describe("declarative relation ownership, direction, and endpoint validation", () => {
  void it("forbids task/adr/diagram/component from linking foreign pairs or wrong directions", assertCoreGuards);
  void it("retains owners and other relations declared by the opposite endpoint", assertOwnerNavigation);
  void it("shares a validated implementation edge between component and module", assertImplementedBy);
  void it("preserves valid links, idempotency, edge IDs, and validates unlink", assertValidAndUnlink);
  void it("enforces wave-1 keyOnly and endpoint rules declared on entity schemas", assertWaveOneGuards);
});
