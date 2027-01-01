import { graphRow } from "../packages/contracts/graph/src/index.ts";
import { defineEntityTestOperation } from "../test-support/entity-test-operations.ts";
import { type GraphRow } from "../packages/contracts/graph/src/index.ts";
import { entityRegressionCalls, entityRegressionOps } from "../test-support/entity-regression-operations.ts";
import assert from "node:assert/strict";
import { it } from "node:test";
import { graph, graphStorage, GRAPH_EVENTS } from "../packages/contracts/graph/src/index.ts";
import { operations, type OperationContext } from "../packages/contracts/operations/src/index.ts";
import { entityExtensions, nextIdentifier, type IdPrefixOverrides } from "../packages/entity-runtime/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createEntityAdr, entityAdr } from "../plugins/entity/adr/src/index.ts";
import { createEntityDefect, entityDefect } from "../plugins/entity/defect/src/index.ts";
import { createEntityOpenQuestion, entityOpenQuestion } from "../plugins/entity/open-question/src/index.ts";
import { createEntityRepository, entityRepository } from "../plugins/entity/repository/src/index.ts";
import { createEntityTask, entityTask } from "../plugins/entity/task/src/index.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createMemoryGraphStorage } from "../plugins/storage/graph-memory/src/index.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { buildCreateFields, parseEditSchema } from "../plugins/page/object/src/schema-edit.ts";
import { createTestHost } from "./dev-workspace-graph.ts";

const resolveScope = (context: OperationContext) => ({
  graphId: context.workspaceId,
  revision: context.revision,
  subject: context.principal.id,
});

const schemaReply = (name: string) => defineEntityTestOperation(name, graphRow);

async function boot(idPrefixes?: IdPrefixOverrides) {
  const storage = createMemoryGraphStorage();
  const defs = [
    ["open-question", entityOpenQuestion, createEntityOpenQuestion],
    ["repository", entityRepository, createEntityRepository],
    ["defect", entityDefect, createEntityDefect],
    ["adr", entityAdr, createEntityAdr],
    ["task", entityTask, createEntityTask],
  ] as const;
  const providers = defs.map(([prefix, token]) => ({ prefix, owner: prefix, token }));
  const perms = defs.flatMap(([prefix]) => [`${prefix}.read`, `${prefix}.write`]);
  const host = createTestHost("developer:id-prefix", "space-a", perms);
  const plugins = defs.map(([, , create]) => create({ resolveScope, ...(idPrefixes ? { idPrefixes } : {}) }));
  const kernel = createKernel({
    inspectExtensions: ({ name }) => (name.startsWith("entity.") ? entityExtensions : undefined),
    plugins: [
      storage,
      createGraph(),
      ...plugins,
      createOperations({ validator: createContractValidator(), host, providers }),
    ],
    grants: {
      "graph-storage-memory": { read: [], provide: [graphStorage] },
      "system.graph": { read: [graphStorage], provide: [{ ...graph, extensions: GRAPH_EVENTS }] },
      operations: { read: providers.map(({ token }) => token), provide: [operations] },
      ...Object.fromEntries(
        plugins.map((plugin) => [plugin.manifest.id, { read: [graph], provide: plugin.manifest.provides }]),
      ),
    },
  });
  await kernel.start();
  const call = entityRegressionCalls(kernel);
  return { kernel, call, host, perms };
}

type Env = Awaited<ReturnType<typeof boot>>;

async function create(env: Env, fields: GraphRow, requestId = crypto.randomUUID()) {
  const res = await env.call(entityRegressionOps.create("open-question.create"), {
    requestId,
    title: "Question",
    context: "Ctx",
    status: "open",
    ...fields,
  });
  assert.equal(res.outcome, "committed");
  return res.value.entity;
}

void it("allocates the next identifier from matching safe counters", () => {
  assert.equal(nextIdentifier("ADR", [undefined, "TASK-999", "ADR-007", "ADR-1x", "ADR-9007199254740992"]), "ADR-008");
  assert.equal(nextIdentifier("ADR", []), "ADR-001");
});

void it("generates sequential reference identifiers and respects explicit values", async () => {
  const env = await boot();
  try {
    const first = await create(env, {});
    const second = await create(env, { identifier: "" });
    const explicit = await create(env, { identifier: "OQ-007" });
    const next = await create(env, {});
    assert.deepEqual(
      [first.identifier, second.identifier, explicit.identifier, next.identifier],
      ["OQ-001", "OQ-002", "OQ-007", "OQ-008"],
    );

    await env.call(entityRegressionOps.discard("open-question.update"), {
      requestId: crypto.randomUUID(),
      id: first.id,
      patch: { title: "Updated title" },
    });
    const updated = await env.call(entityRegressionOps.detail("open-question.get"), { id: first.id });
    assert.equal(updated.entity.identifier, "OQ-001");
  } finally {
    await env.kernel.stop();
  }
});

void it("allocates distinct identifiers for batch creates and overrides per workspace", async () => {
  const env = await boot((context) => (context.workspaceId === "space-b" ? { "open-question": "QST" } : undefined));
  try {
    await create(env, {});
    const batch = await env.call(entityRegressionOps.outcome("open-question.upsert-batch"), {
      requestId: crypto.randomUUID(),
      items: [
        { title: "Batch A", context: "A", status: "open" },
        { title: "Batch B", context: "B", status: "open" },
      ],
      progress: { runId: "r", producerId: "p", processed: 2, total: 2 },
    });
    assert.equal(batch.outcome, "committed");
    const listed = await env.call(entityRegressionOps.list("open-question.list"), {});
    assert.deepEqual(listed.items.map((item) => item.identifier).sort(), ["OQ-001", "OQ-002", "OQ-003"]);

    env.host.set("developer:id-prefix", "space-b", env.perms);
    const overridden = await create(env, {});
    assert.equal(overridden.identifier, "QST-001");
    const next = await create(env, {});
    assert.equal(next.identifier, "QST-002");

    env.host.set("developer:id-prefix", "space-a", env.perms);
    const after = await create(env, {});
    assert.equal(after.identifier, "OQ-004");
  } finally {
    await env.kernel.stop();
  }
});

void it("keeps structural entities without idPrefix and without identifiers", async () => {
  const env = await boot();
  try {
    const schema = await env.call(schemaReply("repository.schema"), {});
    assert.equal(schema.idPrefix, undefined);
    const res = await env.call(entityRegressionOps.create("repository.create"), {
      requestId: crypto.randomUUID(),
      name: "madarch",
    });
    assert.equal(res.outcome, "committed");
    assert.equal(res.value.entity.identifier, undefined);
  } finally {
    await env.kernel.stop();
  }
});

void it("keeps identifier optional in create forms but honors explicit values", () => {
  const schema = parseEditSchema({ fields: ["identifier", "context"], key: ["identifier"] });
  assert.deepEqual(buildCreateFields(schema, { context: "Ctx" }), { context: "Ctx" });
  assert.deepEqual(buildCreateFields(schema, { identifier: "OQ-009", context: "Ctx" }), {
    identifier: "OQ-009",
    context: "Ctx",
  });
});

void it("serializes parallel open-question and task creates without identifier", async () => {
  const env = await boot();
  try {
    const oqs = await Promise.all([
      create(env, { title: "Parallel Q1", context: "Ctx 1" }),
      create(env, { title: "Parallel Q2", context: "Ctx 2" }),
      create(env, { title: "Parallel Q3", context: "Ctx 3" }),
    ]);
    assert.deepEqual(oqs.map((item) => item.identifier).sort(), ["OQ-001", "OQ-002", "OQ-003"]);
    assert.equal(new Set(oqs.map((item) => item.id)).size, 3);

    const cause = await env.call(entityRegressionOps.create("defect.create"), {
      requestId: "task-cause",
      name: "Parallel tasks",
    });
    const causeId = cause.value.entity.id;
    const tasks = await Promise.all([
      env.call(entityRegressionOps.create("task.create"), {
        causeId,
        requestId: crypto.randomUUID(),
        title: "Parallel Task 1",
        status: "todo",
        priority: "medium",
      }),
      env.call(entityRegressionOps.create("task.create"), {
        causeId,
        requestId: crypto.randomUUID(),
        title: "Parallel Task 2",
        status: "todo",
        priority: "medium",
      }),
    ]);
    assert.deepEqual(tasks.map((res) => res.value.entity.identifier).sort(), ["TASK-001", "TASK-002"]);
    assert.equal(new Set(tasks.map((res) => res.value.entity.id)).size, 2);
  } finally {
    await env.kernel.stop();
  }
});

void it("serializes parallel adr.create and adr.upsert calls without identifier", async () => {
  const env = await boot();
  const base = { status: "proposed", context: "C", decision: "D", consequences: "E" };
  try {
    const adrs = await Promise.all([
      env.call(entityRegressionOps.create("adr.create"), {
        ...base,
        requestId: crypto.randomUUID(),
        title: "Parallel ADR 1",
      }),
      env.call(entityRegressionOps.create("adr.create"), {
        ...base,
        requestId: crypto.randomUUID(),
        title: "Parallel ADR 2",
      }),
      env.call(entityRegressionOps.create("adr.upsert"), {
        ...base,
        requestId: crypto.randomUUID(),
        title: "Parallel ADR 3",
      }),
    ]);
    assert.deepEqual(adrs.map((res) => res.value.entity.identifier).sort(), ["ADR-001", "ADR-002", "ADR-003"]);
    assert.equal(new Set(adrs.map((res) => res.value.entity.id)).size, 3);
  } finally {
    await env.kernel.stop();
  }
});

void it("preserves existing identifier on repeated defect.upsert-batch without explicit identifier", async () => {
  const env = await boot();
  try {
    const firstBatch = await env.call(entityRegressionOps.outcome("defect.upsert-batch"), {
      requestId: crypto.randomUUID(),
      items: [{ name: "Crash on empty input", severity: "high" }],
      progress: { runId: "r1", producerId: "p", processed: 1, total: 1 },
    });
    assert.equal(firstBatch.outcome, "committed");

    const secondBatch = await env.call(entityRegressionOps.outcome("defect.upsert-batch"), {
      requestId: crypto.randomUUID(),
      items: [
        { name: "Crash on empty input", severity: "critical" },
        { name: "Missing tooltip", severity: "low" },
      ],
      progress: { runId: "r2", producerId: "p", processed: 2, total: 2 },
    });
    assert.equal(secondBatch.outcome, "committed");

    const listed = await env.call(entityRegressionOps.list("defect.list"), {});
    const byName = new Map(listed.items.map((item) => [item.name, item]));
    assert.equal(byName.get("Crash on empty input")?.identifier, "DEF-001");
    assert.equal(byName.get("Crash on empty input")?.severity, "critical");
    assert.equal(byName.get("Missing tooltip")?.identifier, "DEF-002");
  } finally {
    await env.kernel.stop();
  }
});
