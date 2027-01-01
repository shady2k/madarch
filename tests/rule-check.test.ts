import { entityRegressionCalls, entityRegressionOps } from "../test-support/entity-regression-operations.ts";
import { defineEntityTestOperation, type EntityCall } from "../test-support/entity-test-operations.ts";
import assert from "node:assert/strict";
import { it } from "node:test";
import { graph, graphRow, type GraphRow } from "../packages/contracts/graph/src/index.ts";
import { operations, type OperationContext } from "../packages/contracts/operations/src/index.ts";
import { entityExtensions } from "../packages/entity-runtime/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createEntityRule, entityRule } from "../plugins/entity/rule/src/index.ts";
import { createEntityRuleCheck, entityRuleCheck } from "../plugins/entity/rule-check/src/index.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createMemoryGraph, createTestHost } from "./dev-workspace-graph.ts";

function resolveScope(context: OperationContext) {
  return { graphId: context.workspaceId, revision: context.revision, subject: context.principal.id };
}

async function boot() {
  const harness = createMemoryGraph();
  const defs = [
    ["rule", entityRule, createEntityRule],
    ["rule-check", entityRuleCheck, createEntityRuleCheck],
  ] as const;
  const providers = defs.map(([prefix, token]) => ({ prefix, owner: prefix, token }));
  const perms = defs.flatMap(([prefix]) => [`${prefix}.read`, `${prefix}.write`]);
  const host = createTestHost("developer:alx-5260", "rule-checks", perms);
  const plugins = defs.map(([, , create]) => create({ resolveScope }));
  const kernel = createKernel({
    inspectExtensions: ({ name }) => (name.startsWith("entity.") ? entityExtensions : undefined),
    plugins: [harness.plugin, ...plugins, createOperations({ host, providers, validator: createContractValidator() })],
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

async function create(call: EntityCall, prefix: string, input: GraphRow): Promise<string> {
  const res = await call(entityRegressionOps.create(`${prefix}.create`), { requestId: crypto.randomUUID(), ...input });
  assert.equal(res.outcome, "committed");
  return res.value.entity.id;
}

async function seedChecks(call: EntityCall) {
  const schema = await call(defineEntityTestOperation("rule-check.schema", graphRow), {});
  assert.equal(schema.kind, "arch.rule-check");
  assert.deepEqual(schema.key, ["checkedAt"]);
  const ruleId = await create(call, "rule", {
    identifier: "RULE-CHECK-1",
    statement: "Operations are declared in closed schemas",
    rationale: "Deterministic contract gate",
    status: "active",
  });
  const first = await create(call, "rule-check", {
    ownerId: ruleId,
    ruleVersion: 1,
    checkedAt: "2026-12-25T10:00:00.000Z",
    outcome: "failed",
    details: "Missing input schema",
    checkerRevision: "gates/policy.ts@abc1234",
  });
  const second = await create(call, "rule-check", {
    ownerId: ruleId,
    ruleVersion: 2,
    checkedAt: "2026-12-25T11:00:00.000Z",
    outcome: "passed",
    checkerRevision: "gates/policy.ts@def5678",
  });
  return { ruleId, first, second };
}

async function verifyRuleChecks(call: EntityCall) {
  const { ruleId, first, second } = await seedChecks(call);
  const page = await call(entityRegressionOps.list("rule-check.list"), {});
  assert.equal(page.total, 2);
  assert.deepEqual(page.items.map((item) => item.ruleVersion).sort(), [1, 2]);
  const firstVersion = await call(entityRegressionOps.list("rule-check.list"), {
    where: { ruleVersion: 1 },
  });
  assert.equal(firstVersion.total, 1);
  assert.deepEqual(
    firstVersion.items.map((item) => item.ruleVersion),
    [1],
  );
  const detail = await call(entityRegressionOps.detail("rule-check.get"), { id: second });
  assert.deepEqual(
    detail.outgoing.map(({ relationType, toId }) => ({ relationType, toId })),
    [{ relationType: "rule-check-rule", toId: ruleId }],
  );
  assert.notEqual(first, second);
  await assert.rejects(() =>
    call(entityRegressionOps.create("rule-check.create"), {
      requestId: crypto.randomUUID(),
      ruleVersion: 3,
      checkedAt: "2026-12-25T12:00:00.000Z",
      outcome: "passed",
    }),
  );
}

void it("stores rule check history per rule version linked to the rule", async () => {
  const { kernel, call } = await boot();
  try {
    await verifyRuleChecks(call);
  } finally {
    await kernel.stop();
  }
});
