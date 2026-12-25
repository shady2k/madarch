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
      "automation-storage-postgres": {
        read: [storage],
        provide: [{ ...automationStore, extensions: [{ slot: "event", id: "automation.queued" }] }],
      },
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
    const finished = {
      ...run,
      status: "failed",
      error: "Automation progress was not persisted",
      summary: { records: 3, errors: 1 },
      finishedAt: new Date().toISOString(),
    } as const;
    assert.equal(await store.finishRun(finished, signal), true);
    assert.equal(await store.finishRun({ ...finished, status: "completed" }, signal), false);
    assert.equal(await store.appendProgress(workspaceId, runId, { ...event, sequence: 2 }, signal), false);
    assert.deepEqual(await store.listRuns(workspaceId, signal), [finished]);
  });
});

const stage: Parameters<AutomationStore["queueRun"]>[1] = async (handle) => {
  assert.equal(typeof handle, "symbol");
  await Promise.resolve();
};

void test("queue staging rolls back with the run and queued cancellation wins over claim", async () => {
  const workspaceId = crypto.randomUUID();
  const signal = NO_ABORT();
  const rule = {
    workspaceId,
    ruleId: "queued",
    revision: "1",
    principalId: "alice",
    name: "Queued rule",
    enabled: true,
    operation: "fill.run",
    trigger: { topic: "source.changed" },
    permissions: ["fill.write"],
  } satisfies AutomationRule;
  const run = {
    workspaceId,
    runId: "queued-run",
    ruleId: rule.ruleId,
    ruleRevision: rule.revision,
    name: rule.name,
    startedAt: new Date().toISOString(),
    status: "queued",
  } as const satisfies AutomationRun;
  await withAutomation(async (store) => {
    await store.saveRule(rule, null, signal);
    const failedStage = () => Promise.reject(new Error("Queue unavailable"));
    await assert.rejects(() => store.queueRun(run, failedStage, signal), /rolled_back/);
    assert.equal(await store.getRun(workspaceId, run.runId, signal), undefined);
    assert.equal(await store.queueRun({ ...run, ruleRevision: "stale" }, stage, signal), false);
    assert.equal(await store.queueRun(run, stage, signal), true);
    assert.equal(await store.cancelQueuedRun(workspaceId, run.runId, run.startedAt, signal), true);
    assert.equal(await store.claimRun(workspaceId, run.runId, signal), undefined);
    const next = { ...run, runId: "next" };
    assert.equal(await store.queueRun(next, stage, signal), true);
    assert.equal((await store.claimRun(workspaceId, next.runId, signal))?.status, "running");
    assert.equal(await store.claimRun(workspaceId, next.runId, signal), undefined);
  });
});
