import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { graph } from "../packages/contracts/graph/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { operations, type Operations } from "../packages/contracts/operations/src/index.ts";
import { createEntityAdr, entityAdr } from "../plugins/entity/adr/src/index.ts";
import { ADR_TYPE_RULE, type AdrEntity } from "../plugins/entity/adr/src/spec.ts";
import { createEntityDiagram, entityDiagram } from "../plugins/entity/diagram/src/index.ts";
import { DIAGRAM_TYPE_RULE, type DiagramEntity } from "../plugins/entity/diagram/src/spec.ts";
import { createEntityTask, entityTask } from "../plugins/entity/task/src/index.ts";
import { TASK_TYPE_RULE, type TaskEntity } from "../plugins/entity/task/src/spec.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createMemoryGraph, createTestHost } from "./dev-workspace-graph.ts";

interface WriteResult<T> {
  readonly outcome: "rolled_back" | "committed" | "unknown";
  readonly value?: T;
}
interface ListView<T> {
  readonly items: readonly T[];
  readonly total: number;
}

const PERMS = ["task.read", "task.write", "adr.read", "adr.write", "diagram.read", "diagram.write"];
const taskExtensions = [{ slot: "entity", id: TASK_TYPE_RULE.kind }];
const adrExtensions = [{ slot: "entity", id: ADR_TYPE_RULE.kind }];
const diagramExtensions = [{ slot: "entity", id: DIAGRAM_TYPE_RULE.kind }];
const resolveScope = (ctx: { workspaceId: string; principal: { id: string }; revision: string }) => ({
  graphId: ctx.workspaceId,
  subject: ctx.principal.id,
  revision: ctx.revision,
});

async function setup() {
  const graphHarness = createMemoryGraph();
  const host = createTestHost("alice", "graph-audit", PERMS);
  let tick = 10;
  const now = () => `2026-12-19T20:10:${String(tick++).padStart(2, "0")}.000Z`;
  const kernel = createKernel({
    plugins: [
      graphHarness.plugin,
      createEntityTask({ resolveScope, now }),
      createEntityAdr({ resolveScope, now }),
      createEntityDiagram({ resolveScope, now }),
      createOperations({
        validator: createContractValidator(),
        host,
        providers: [
          { token: entityTask, owner: "task", prefix: "task" },
          { token: entityAdr, owner: "adr", prefix: "adr" },
          { token: entityDiagram, owner: "diagram", prefix: "diagram" },
        ],
      }),
    ],
    grants: {
      "memory-graph": { read: [], provide: [graph] },
      "system.entity.task": { read: [graph], provide: [{ ...entityTask, extensions: taskExtensions }] },
      "system.entity.adr": { read: [graph], provide: [{ ...entityAdr, extensions: adrExtensions }] },
      "system.entity.diagram": { read: [graph], provide: [{ ...entityDiagram, extensions: diagramExtensions }] },
      operations: { read: [entityTask, entityAdr, entityDiagram], provide: [operations] },
    },
  });
  await kernel.start();
  const call = <T>(name: string, input: unknown) =>
    kernel.use(operations, (ops: Operations) => ops.invoke(name, input)) as Promise<T>;
  return { kernel, call };
}

type Caller = Awaited<ReturnType<typeof setup>>["call"];

async function verifyTaskCompositeIdentity(call: Caller): Promise<void> {
  const schema = await call<{
    idField: string;
    uniqueKeys: readonly { fields: readonly string[]; optional: boolean }[];
    statuses: readonly string[];
  }>("task.schema", {});
  assert.equal(schema.idField, "id");
  assert.deepEqual(schema.uniqueKeys, [{ fields: ["tracker", "externalKey"], optional: true }]);
  assert.ok(schema.statuses.includes("deferred") && schema.statuses.includes("tombstone"));
  const gh = await call<WriteResult<{ entity: TaskEntity }>>("task.create", {
    requestId: "t-gh",
    title: "Issue 42",
    tracker: "github",
    externalKey: "42",
  });
  const gl = await call<WriteResult<{ entity: TaskEntity }>>("task.create", {
    requestId: "t-gl",
    title: "Issue 42",
    tracker: "gitlab",
    externalKey: "42",
  });
  const local = await call<WriteResult<{ entity: TaskEntity }>>("task.create", {
    requestId: "t-loc",
    title: "Issue 42",
  });
  const ids = new Set([gh.value?.entity.id, gl.value?.entity.id, local.value?.entity.id]);
  assert.equal(ids.size, 3);
  assert.equal((await call<ListView<TaskEntity>>("task.list", {})).total, 3);
  const byRef = await call<ListView<TaskEntity>>("task.list", { tracker: "GITLAB", externalKey: "42" });
  assert.deepEqual(
    byRef.items.map((t) => t.id),
    [gl.value?.entity.id],
  );
  await call("task.create", { requestId: "t-loc2", title: "Issue 42" });
  assert.equal((await call<ListView<TaskEntity>>("task.list", {})).total, 4);
}

async function verifyTaskGuardsAndStatuses(call: Caller): Promise<void> {
  await call("task.create", { requestId: "d1", id: "t-d1", title: "D1", tracker: "a:b", externalKey: "c" });
  await call("task.create", { requestId: "d2", id: "t-d2", title: "D2", tracker: "a", externalKey: "b:c" });
  await assert.rejects(
    () => call("task.create", { requestId: "dup", title: "Dup", tracker: " GitHub ", externalKey: " 42 " }),
    /Operation failed/,
  );
  await assert.rejects(() => call("task.create", { requestId: "h1", title: "H", tracker: "jira" }), /Operation failed/);
  await assert.rejects(
    () => call("task.create", { requestId: "h2", title: "H", externalKey: "99" }),
    /Operation failed/,
  );
  await assert.rejects(
    () => call("task.update", { requestId: "ud", id: "t-d2", patch: { tracker: "a:b", externalKey: "c" } }),
    /Operation failed/,
  );
  await call("task.update", { requestId: "uo", id: "t-d1", patch: { status: "deferred", title: "D1 renamed" } });
  await call("task.update", { requestId: "ut", id: "t-d2", patch: { status: "tombstone" } });
  assert.equal((await call<ListView<TaskEntity>>("task.list", { status: "deferred" })).total, 1);
  assert.equal((await call<ListView<TaskEntity>>("task.list", { status: "tombstone" })).total, 1);
  const summary = await call<{ byStatus: Record<string, number> }>("task.summary", {});
  assert.equal(summary.byStatus["deferred"], 1);
  assert.equal(summary.byStatus["tombstone"], 1);
}

type AdrListRow = AdrEntity & { shortId: string; summary: string; createdBy: string };

async function assertAdrListContract(call: Caller): Promise<void> {
  const byId = await call<ListView<AdrListRow>>("adr.list", { identifier: "ADR-0033" });
  assert.equal(byId.total, 1);
  const item = byId.items[0];
  assert.ok(item);
  assert.equal(item.shortId, "ADR-0033");
  assert.equal(item.title, "Compat");
  assert.equal(item.summary, "");
  assert.ok(typeof item.createdBy === "string" && item.createdBy.length > 0);
  for (const heavy of ["context", "decision", "consequences"]) assert.equal(heavy in item, false);
  assert.equal(item.outcome, "superseded");
  assert.equal(item.decision_reason, "Matches legacy");
  assert.equal(item.decided_at, "2026-12-19T18:00:00Z");
  const full = await call<{ entity: AdrEntity }>("adr.get", { id: "adr-compat" });
  assert.deepEqual([full.entity.context, full.entity.decision, full.entity.consequences], ["Import", "Store", ""]);
  const plain = (await call<ListView<AdrListRow>>("adr.list", {})).items.find((a) => a.id === "adr-plain");
  assert.equal(plain?.shortId, "adr-plain");
}

async function verifyAdrCompatFields(call: Caller): Promise<void> {
  const schema = await call<{ fields: readonly string[] }>("adr.schema", {});
  for (const field of ["identifier", "outcome", "decision_reason", "decided_at"]) {
    assert.ok(schema.fields.includes(field));
  }
  await call("adr.create", { requestId: "a-plain", id: "adr-plain", title: "Plain", context: "C", decision: "D" });
  await call("adr.create", {
    requestId: "a-compat",
    id: "adr-compat",
    title: "Compat",
    context: "Import",
    decision: "Store",
    identifier: "ADR-0033",
    outcome: "accepted",
    decision_reason: "Matches legacy",
    decided_at: "2026-12-19T18:00:00Z",
  });
  await call("adr.update", { requestId: "a-upd", id: "adr-compat", patch: { outcome: "superseded" } });
  await assertAdrListContract(call);
  const found = await call<ListView<AdrEntity>>("adr.search", { query: "matches legacy" });
  assert.deepEqual(
    found.items.map((a) => a.id),
    ["adr-compat"],
  );
}

async function assertDiagramRejects(call: Caller): Promise<void> {
  const bad = [
    { requestId: "gn", title: "N", content: "A-->B" },
    { requestId: "gb", title: "B", format: "svg", content: "<svg/>" },
    { requestId: "gc", title: "C", format: "mermaid", content: "   " },
  ];
  for (const input of bad) await assert.rejects(() => call("diagram.create", input), /Invalid input/);
}

async function verifyDiagramFormats(call: Caller): Promise<void> {
  const schema = await call<{ formats: readonly string[]; sourceField: string; formatField: string }>(
    "diagram.schema",
    {},
  );
  assert.equal(schema.sourceField, "content");
  assert.equal(schema.formatField, "format");
  for (const fmt of ["mermaid", "likec4", "archify"]) assert.ok(schema.formats.includes(fmt));
  const samples = [
    { requestId: "gm", id: "dgm-m", title: "M", format: "mermaid", content: "flowchart LR\nA-->B" },
    { requestId: "gl", id: "dgm-l", title: "L", format: "likec4", content: "specification {}" },
    { requestId: "ga", id: "dgm-a", title: "A", format: "archify", content: "erDiagram\nT ||--o{ E : l" },
  ];
  for (const input of samples) await call("diagram.create", input);
  await assertDiagramRejects(call);
  const archify = await call<{ entity: DiagramEntity }>("diagram.get", { id: "dgm-a" });
  assert.equal(archify.entity.format, "archify");
  assert.ok(archify.entity.content.includes("erDiagram"));
  const summary = await call<{ byFormat: Record<string, number> }>("diagram.summary", {});
  assert.deepEqual(
    { m: summary.byFormat["mermaid"], l: summary.byFormat["likec4"], a: summary.byFormat["archify"] },
    { m: 1, l: 1, a: 1 },
  );
}

void describe("catalog audit refinements for task, adr, and diagram plugins", () => {
  void it("keeps composite external keys unique without merging local tasks and supports deferred/tombstone", async () => {
    const env = await setup();
    try {
      await verifyTaskCompositeIdentity(env.call);
      await verifyTaskGuardsAndStatuses(env.call);
    } finally {
      await env.kernel.stop();
    }
  });
  void it("supports doc.decision compatibility fields on adr entities", async () => {
    const env = await setup();
    try {
      await verifyAdrCompatFields(env.call);
    } finally {
      await env.kernel.stop();
    }
  });
  void it("stores explicit source and format for mermaid, likec4, and archify diagrams", async () => {
    const env = await setup();
    try {
      await verifyDiagramFormats(env.call);
    } finally {
      await env.kernel.stop();
    }
  });
});
