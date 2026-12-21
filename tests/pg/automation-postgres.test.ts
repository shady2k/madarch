import assert from "node:assert/strict";
import { test } from "node:test";
import {
  automationStore,
  type AutomationRule,
  type AutomationRun,
  type AutomationStore,
} from "../../packages/contracts/automation/src/index.ts";
import { storage } from "../../packages/contracts/storage/src/index.ts";
import { createKernel } from "../../packages/kernel/src/bootstrap.ts";
import { createPostgresAutomationStorage } from "../../plugins/storage/automation/src/index.ts";
import { createPostgres } from "../../plugins/storage/postgres/src/index.ts";
import { NO_ABORT, PG_GRANTS, PG_URL } from "./pg-helpers.ts";

async function withAutomation(fn: (store: AutomationStore) => Promise<void>) {
  const kernel = createKernel({
    plugins: [createPostgres({ connectionString: PG_URL }), createPostgresAutomationStorage()],
    grants: {
      ...PG_GRANTS,
      "automation-storage-postgres": { read: [storage.name], provide: [automationStore.name] },
    },
  });
  try {
    await kernel.start();
    await kernel.use(automationStore, fn);
  } finally {
    await kernel.stop();
  }
}

void test("automation rules use workspace isolation and compare-and-set revisions", async () => {
  const workspaceId = crypto.randomUUID();
  const rule: AutomationRule = {
    workspaceId,
    ruleId: "fill",
    revision: "1",
    principalId: "alice",
    name: "Fill",
    enabled: true,
    operation: "fill.run",
    trigger: { topic: "source.changed" },
    permissions: ["fill.write"],
  };
  const signal = NO_ABORT();
  await withAutomation(async (store) => {
    assert.equal(await store.saveRule(rule, null, signal), true);
    assert.equal(await store.saveRule(rule, null, signal), false);
    const results = await Promise.all(["2", "3"].map((revision) => store.saveRule({ ...rule, revision }, "1", signal)));
    assert.equal(results.filter(Boolean).length, 1);
    assert.equal(await store.deleteRule(workspaceId, rule.ruleId, "1", signal), false);
    assert.deepEqual(await store.listRules("other", signal), []);
    const current = await store.getRule(workspaceId, rule.ruleId, signal);
    assert.ok(current);
    assert.equal(await store.deleteRule(workspaceId, rule.ruleId, current.revision, signal), true);
    assert.equal(await store.getRule(workspaceId, rule.ruleId, signal), undefined);
  });
});

void test("run history survives restart and terminal state rejects further writes", async () => {
  const run = {
    workspaceId: crypto.randomUUID(),
    runId: "run",
    ruleId: "fill",
    ruleRevision: "1",
    name: "Fill",
    startedAt: new Date().toISOString(),
    status: "running",
  } as const satisfies AutomationRun;
  const { workspaceId, runId } = run;
  const signal = NO_ABORT();
  const event = { sequence: 1, at: run.startedAt, kind: "usage", value: { totalTokens: 3 } } as const;
  await withAutomation(async (store) => {
    await store.createRun(run, signal);
    assert.equal(await store.appendProgress(workspaceId, runId, event, signal), true);
    assert.equal(await store.appendProgress(workspaceId, runId, event, signal), false);
  });
  await withAutomation(async (store) => {
    assert.deepEqual(await store.getRun(workspaceId, runId, signal), run);
    assert.deepEqual(await store.listProgress(workspaceId, runId, signal), [event]);
    assert.equal(await store.getRun("other", runId, signal), undefined);
    const finished = { ...run, status: "completed", finishedAt: new Date().toISOString() } as const;
    assert.equal(await store.finishRun(finished, signal), true);
    assert.equal(await store.finishRun({ ...finished, status: "failed" }, signal), false);
    assert.equal(await store.appendProgress(workspaceId, runId, { ...event, sequence: 2 }, signal), false);
    assert.deepEqual(await store.listRuns(workspaceId, signal), [finished]);
  });
});
