import { graphRow } from "../packages/contracts/graph/src/index.ts";
import { defineEntityTestOperation } from "../test-support/entity-test-operations.ts";
import { type GraphRow } from "../packages/contracts/graph/src/index.ts";
import { entityRegressionCalls, entityRegressionOps } from "../test-support/entity-regression-operations.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import assert from "node:assert/strict";
import { it } from "node:test";
import { graph } from "../packages/contracts/graph/src/index.ts";
import { operations, type OperationContext } from "../packages/contracts/operations/src/index.ts";
import { entityExtensions } from "../packages/entity-runtime/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createEntityAdr, entityAdr } from "../plugins/entity/adr/src/index.ts";
import { createEntityFile, entityFile } from "../plugins/entity/file/src/index.ts";
import { createEntityMilestone, entityMilestone } from "../plugins/entity/milestone/src/index.ts";
import { createEntityOpenQuestion, entityOpenQuestion } from "../plugins/entity/open-question/src/index.ts";
import { createEntityPerson, entityPerson } from "../plugins/entity/person/src/index.ts";
import { createEntityRepository, entityRepository } from "../plugins/entity/repository/src/index.ts";
import { createEntityRequirement, entityRequirement } from "../plugins/entity/requirement/src/index.ts";
import { createEntityRule, entityRule } from "../plugins/entity/rule/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { PRODUCT_MANAGEMENT_PRESET } from "../plugins/preset/product-management/src/index.ts";
import { createMemoryGraph, createTestHost } from "./dev-workspace-graph.ts";

const defs = [
  ["adr", entityAdr, createEntityAdr],
  ["file", entityFile, createEntityFile],
  ["milestone", entityMilestone, createEntityMilestone],
  ["open-question", entityOpenQuestion, createEntityOpenQuestion],
  ["person", entityPerson, createEntityPerson],
  ["repository", entityRepository, createEntityRepository],
  ["requirement", entityRequirement, createEntityRequirement],
  ["rule", entityRule, createEntityRule],
] as const;

function resolveScope(context: OperationContext) {
  return { graphId: context.workspaceId, revision: context.revision, subject: context.principal.id };
}

const schemaReply = (name: string) => defineEntityTestOperation(name, graphRow);

async function boot() {
  const harness = createMemoryGraph();
  const providers = defs.map(([prefix, token]) => ({ prefix, owner: prefix, token }));
  const perms = defs.flatMap(([p]) => [`${p}.read`, `${p}.write`]);
  const host = createTestHost("developer:alx-4805", "product-loop", perms);
  const plugins = defs.map(([, , create]) => create({ resolveScope }));
  const kernel = createKernel({
    inspectExtensions: ({ name }) => (name.startsWith("entity.") ? entityExtensions : undefined),
    plugins: [harness.plugin, ...plugins, createOperations({ validator: createContractValidator(), host, providers })],
    grants: {
      "memory-graph": { read: [], provide: [graph] },
      operations: { read: providers.map(({ token }) => token), provide: [operations] },
      ...Object.fromEntries(
        plugins.map((plugin) => [plugin.manifest.id, { read: [graph], provide: plugin.manifest.provides }]),
      ),
    },
  });
  await kernel.start();
  const call = entityRegressionCalls(kernel);
  return { kernel, call };
}

type Env = Awaited<ReturnType<typeof boot>>;

async function createOne(env: Env, prefix: string, input: GraphRow): Promise<string> {
  const res = await env.call(entityRegressionOps.create(`${prefix}.create`), {
    requestId: crypto.randomUUID(),
    ...input,
  });
  assert.equal(res.outcome, "committed");
  return res.value.entity.id;
}

async function linkOne(env: Env, prefix: string, relationType: string, fromId: string, toId: string): Promise<void> {
  await env.call(entityRegressionOps.discard(`${prefix}.relation.link`), {
    requestId: crypto.randomUUID(),
    relationType,
    fromId,
    toId,
  });
}

async function setupOpenQuestionTargets(env: Env) {
  const msId = await createOne(env, "milestone", {
    identifier: "MS-DOGFOODING-V2",
    name: "Dogfooding v2",
    status: "active",
    criterion: "Live PG",
  });
  const adrId = await createOne(env, "adr", {
    title: "Contract versions",
    status: "accepted",
    context: "Need clean tokens",
    decision: "Use version",
  });
  const reqId = await createOne(env, "requirement", { identifier: "REQ-1", statement: "Live CRUD" });
  const personId = await createOne(env, "person", { uid: "alex", name: "Alex" });
  return { msId, adrId, reqId, personId };
}

const updateQuestion = entityRegressionOps.discard("open-question.update");
const readQuestion = entityRegressionOps.detail("open-question.get");
const unlinkQuestion = entityRegressionOps.discard("open-question.relation.unlink");

async function verifyOpenQuestion(env: Env): Promise<void> {
  const schema = await env.call(schemaReply("open-question.schema"), {});
  assert.equal(schema.kind, "doc.open-question");
  const { msId, adrId, reqId, personId } = await setupOpenQuestionTargets(env);
  const oqId = await createOne(env, "open-question", {
    identifier: "OQ-1",
    title: "How to deploy stand?",
    context: "Need PG persistence",
    options: "A: PG, B: Memory",
    recommendation: "A: PG",
    status: "open",
    owner: "Alex",
  });
  await env.call(updateQuestion, {
    requestId: crypto.randomUUID(),
    id: oqId,
    patch: { status: "resolved", recommendation: "PG chosen" },
  });
  await assert.rejects(() =>
    env.call(updateQuestion, { requestId: crypto.randomUUID(), id: oqId, patch: { status: "bogus" } }),
  );
  await linkOne(env, "open-question", "partOf", oqId, msId);
  await linkOne(env, "open-question", "resolved-by", oqId, adrId);
  await linkOne(env, "open-question", "affects", oqId, reqId);
  await linkOne(env, "open-question", "owned-by", oqId, personId);
  const view = await env.call(readQuestion, { id: oqId });
  assert.equal(view.entity.status, "resolved");
  assert.equal(view.outgoing.length, 4);
  await env.call(unlinkQuestion, {
    requestId: crypto.randomUUID(),
    relationType: "affects",
    fromId: oqId,
    toId: reqId,
  });
  const after = await env.call(readQuestion, { id: oqId });
  assert.equal(after.outgoing.length, 3);
}

async function verifyRule(env: Env): Promise<void> {
  const schema = await env.call(schemaReply("rule.schema"), {});
  assert.equal(schema.kind, "arch.rule");
  const repoId = await createOne(env, "repository", { name: "madarch" });
  const fileId = await createOne(env, "file", { path: "gates/apps-boundary.ts", ownerId: repoId });
  const adrId = await createOne(env, "adr", {
    title: "No plugins in apps",
    status: "accepted",
    context: "Thin shell",
    decision: "Gate apps/**",
  });
  const ruleId = await createOne(env, "rule", {
    identifier: "RULE-1",
    statement: "No plugin implementations in apps/**",
    rationale: "Keep app shell declarative",
    status: "active",
  });
  await linkOne(env, "rule", "based-on", ruleId, adrId);
  await linkOne(env, "rule", "enforced-by", ruleId, fileId);
  await env.call(entityRegressionOps.discard("rule.update"), {
    requestId: crypto.randomUUID(),
    id: ruleId,
    patch: { status: "retired" },
  });
  await assert.rejects(() =>
    env.call(entityRegressionOps.discard("rule.update"), {
      requestId: crypto.randomUUID(),
      id: ruleId,
      patch: { status: "invalid" },
    }),
  );
  const view = await env.call(entityRegressionOps.detail("rule.get"), {
    id: ruleId,
  });
  assert.equal(view.entity.status, "retired");
  assert.deepEqual(view.outgoing.map((e) => e.relationType).sort(), ["based-on", "enforced-by"]);
}

void it("supports open-question CRUD, status transitions, and links", async () => {
  const env = await boot();
  try {
    await verifyOpenQuestion(env);
  } finally {
    await env.kernel.stop();
  }
});

void it("supports rule CRUD, status transitions, and enforced-by links", async () => {
  const env = await boot();
  try {
    await verifyRule(env);
  } finally {
    await env.kernel.stop();
  }
});

void it("wires open-question and rule into product-management preset", () => {
  const ids = PRODUCT_MANAGEMENT_PRESET.sections.map((s) => s.id);
  assert.ok(ids.includes("open-question"));
  assert.ok(ids.includes("rule"));
  assert.ok(PRODUCT_MANAGEMENT_PRESET.permissions.includes("open-question.write"));
  assert.ok(PRODUCT_MANAGEMENT_PRESET.permissions.includes("rule.write"));
});
