import { z } from "zod";
import { graphRow } from "../../packages/contracts/graph/src/index.ts";
import { defineEntityTestOperation } from "../../test-support/entity-test-operations.ts";
import { createContractValidator } from "../../plugins/platform/contract-validator/src/index.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { automationStore, type AutomationRule } from "../../packages/contracts/automation/src/index.ts";
import { operations, type Operations } from "../../packages/contracts/operations/src/index.ts";
import { storage } from "../../packages/contracts/storage/src/index.ts";
import { createKernel } from "../../packages/kernel/src/bootstrap.ts";
import {
  automationOperations,
  createAutomationOperations,
} from "../../plugins/platform/automation-operations/src/index.ts";
import { previewAutomationSchedule } from "../../plugins/platform/automation-operations/src/rule-operations.ts";
import {
  createAutomationRule,
  deleteAutomationRule,
} from "../../plugins/platform/automation-operations/src/write-operations.ts";
import { createOperations } from "../../plugins/platform/operations/src/index.ts";
import { createPostgresAutomationStorage } from "../../plugins/storage/automation/src/index.ts";
import { createPostgres } from "../../plugins/storage/postgres/src/index.ts";
import { NO_ABORT, PG_GRANTS, PG_URL } from "./pg-helpers.ts";

const rule = graphRow.and(z.object({ revision: z.string(), enabled: z.boolean() }));
const updateRule = defineEntityTestOperation("automation.rule.update", z.object({ value: rule }));
const readRule = defineEntityTestOperation("automation.rule.get", z.object({ rule }));
const listRules = defineEntityTestOperation("automation.rule.list", z.object({ items: rule.array() }));

async function verifySchedulePreview(ops: Operations) {
  const input = { cron: "0 9 * * *", timeZone: "Europe/Moscow" };
  const { occurrences } = await previewAutomationSchedule.call(ops, input);
  assert.equal(occurrences.length, 5);
  for (const occurrence of occurrences) assert.match(occurrence, /T06:00:00\.000Z$/u);
  const limited = await previewAutomationSchedule.call(ops, { ...input, count: 1 });
  assert.equal(limited.occurrences.length, 1);
  assert.match(limited.occurrences[0] ?? "", /T06:00:00\.000Z$/u);
  await assert.rejects(() => previewAutomationSchedule.call(ops, { ...input, count: 0 }), /Invalid input/);
}

async function verifyPersistedRule(
  kernel: ReturnType<typeof createKernel>,
  workspaceId: string,
  { ruleId: id, revision }: Pick<AutomationRule, "ruleId" | "revision">,
  input: AutomationRule["input"],
  permissions: readonly string[],
) {
  const saved = await kernel.use(automationStore, (store) => store.getRule(workspaceId, id, NO_ABORT()));
  assert.ok(saved);
  assert.equal(saved.revision, revision);
  assert.deepEqual(saved.input, input);
  assert.equal(saved.principalId, "alice");
  assert.deepEqual(saved.permissions, permissions);
}

async function exerciseCrud(
  ops: Operations,
  kernel: ReturnType<typeof createKernel>,
  workspaceId: string,
  permissions: string[],
) {
  await verifySchedulePreview(ops);
  const definition = { name: "Fill", enabled: true, trigger: { topic: "source.changed" }, operation: "fill.run" };
  const input = { revision: "HEAD", nested: [null, false, { "custom:key": 0 }] };
  await assert.rejects(
    () =>
      ops.invoke(createAutomationRule.name, {
        ...definition,
        input,
        principalId: "mallory",
        permissions: ["admin"],
      }),
    /Invalid input/,
  );
  const { value } = await createAutomationRule.call(ops, { ...definition, input });
  const { ruleId: id, revision } = value;
  await verifyPersistedRule(kernel, workspaceId, value, input, permissions);
  const updated = await updateRule.call(ops, { id, revision, ...definition, enabled: false });
  assert.equal(updated.value.enabled, false);
  assert.equal(Object.hasOwn(updated.value, "input"), false);
  const cleared = await updateRule.call(ops, {
    id,
    revision: updated.value.revision,
    ...definition,
    enabled: false,
    input: null,
  });
  assert.equal(cleared.value.input, null);
  assert.deepEqual(await readRule.call(ops, { id }), { rule: cleared.value });
  await verifyDeletion(ops, permissions, id, revision, cleared);
}

async function verifyDeletion(
  ops: Operations,
  permissions: string[],
  id: string,
  revision: string,
  cleared: Awaited<ReturnType<typeof updateRule.call>>,
) {
  await assert.rejects(() => deleteAutomationRule.call(ops, { id, revision }), /Operation failed/);
  permissions.splice(1, 1);
  await assert.rejects(() => deleteAutomationRule.call(ops, { id, revision: cleared.value.revision }));
  assert.deepEqual(await listRules.call(ops, {}), { items: [cleared.value] });
  permissions.push("automation.write");
  assert.deepEqual(await deleteAutomationRule.call(ops, { id, revision: cleared.value.revision }), {
    outcome: "committed",
    value: { id },
  });
  assert.deepEqual(await listRules.call(ops, {}), { items: [] });
}

void test("automation registry previews schedules, persists rules and rejects invalid writes", async () => {
  const workspaceId = crypto.randomUUID();
  const permissions = ["automation.read", "automation.write", "fill.write"];
  const host = {
    current: () => ({
      workspaceId,
      principal: { id: "alice" },
      revision: "1",
      permissions,
      signal: NO_ABORT(),
      opaque: undefined,
    }),
    subscribe: () => () => undefined,
  };
  const pgStorage = createPostgresAutomationStorage();
  const kernel = createKernel({
    plugins: [
      createPostgres({ connectionString: PG_URL }),
      pgStorage,
      createAutomationOperations(() => permissions),
      createOperations({
        validator: createContractValidator(),
        host,
        providers: [{ token: automationOperations, owner: "automation-operations", prefix: "automation" }],
      }),
    ],
    grants: {
      ...PG_GRANTS,
      "automation-storage-postgres": { read: [storage], provide: pgStorage.manifest.provides },
      "automation-operations": { read: [automationStore], provide: [automationOperations] },
      operations: { read: [automationOperations], provide: [operations] },
    },
  });
  await kernel.start();
  try {
    await kernel.use(operations, (ops) => exerciseCrud(ops, kernel, workspaceId, permissions));
  } finally {
    await kernel.stop();
  }
});
