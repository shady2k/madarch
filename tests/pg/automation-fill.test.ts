import { defineEntityTestOperation } from "../../test-support/entity-test-operations.ts";
import { browserWorkspaceOps } from "../../test-support/browser-workspace-operations.ts";
import { automationTestOps as automation } from "../../test-support/automation-test-operations.ts";
import { fixtureFillRun as fill } from "../../test-support/fill-test-operations.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { AutomationRun } from "../../packages/contracts/automation/src/index.ts";
import { graphRow } from "../../packages/contracts/graph/src/graph-values.ts";
import { eventsListOperation } from "../../packages/contracts/graph/src/operations.ts";
import { operations, type Operations } from "../../packages/contracts/operations/src/index.ts";
import { queue, type Queue } from "../../packages/contracts/queue/src/index.ts";
import { startAutomationRun } from "../../plugins/platform/automation-operations/src/index.ts";
import {
  createAutomationRule,
  deleteAutomationRule,
} from "../../plugins/platform/automation-operations/src/write-operations.ts";
import { seedDoc, withRoot } from "../ai-acp-accept-fx.ts";
import { prodKernel } from "./operation-receipts-fx.ts";

const startRunWithExtraFields = defineEntityTestOperation(startAutomationRun.name, graphRow);
const serviceBatch = defineEntityTestOperation("service.upsert-batch", graphRow);

async function waitForRun(ops: Operations, runId: string) {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    const detail = await automation.getRun.call(ops, { id: runId });
    if (detail.run.finishedAt) return detail;
    await Bun.sleep(50);
  }
  assert.fail("Worker did not persist a terminal status");
}

async function queueFill(ops: Operations) {
  const { value: rule } = await createAutomationRule.call(ops, {
    name: "Fill",
    trigger: { manual: true },
    enabled: true,
    operation: fill.dispatch.name,
    input: { source: { kind: "git-repo", revision: "HEAD" }, producers: ["agent"] },
  });
  const input = { id: rule.ruleId, revision: rule.revision };
  await assert.rejects(() => startRunWithExtraFields.call(ops, { ...input, actor: { id: "forged" }, via: "mcp" }));
  const { value } = await startAutomationRun.call(ops, input);
  assert.equal(value.status, "queued");
  return { ...value, ruleId: input.id };
}

async function verifyManualAudit(ops: Operations, run: Pick<AutomationRun, "runId">) {
  const {
    items: [queued],
  } = await eventsListOperation.call(ops, { topic: "automation.queued", entityId: run.runId });
  const audit = graphRow.parse(queued?.audit);
  assert.equal(graphRow.parse(audit.actor).name, "Fill");
  assert.equal(audit.via, "automation:manual");
  assert.equal(audit.effectivePrincipal, undefined);
  const id = graphRow.parse(audit.causedBy).eventId;
  assert.ok(typeof id === "string" && id.length > 0);
  const {
    items: [root],
  } = await eventsListOperation.call(ops, { id });
  const rootAudit = graphRow.parse(root?.audit);
  assert.equal(graphRow.parse(rootAudit.actor).id, "pg-auto-actor");
  assert.equal(rootAudit.via, "web");
}

void test("PostgreSQL links a queued manual automation to its initiating actor", { timeout: 15000 }, () =>
  withRoot(async () => {
    const { k } = prodKernel(crypto.randomUUID(), () => "");
    try {
      await k.start();
      await k.use(operations, async (ops) => {
        const run = await queueFill(ops.forWeb?.() ?? ops);
        await verifyManualAudit(ops, run);
      });
    } finally {
      await k.stop();
    }
  }),
);

function queueUnrelatedEvents(broker: Queue) {
  const workspaceId = crypto.randomUUID();
  return broker.enqueue(
    Array.from({ length: 48 }, (_, i) => ({
      channel: "automation",
      subscriptionId: "automation.event",
      event: { id: String(i), workspaceId, topic: "entity.created", payload: null },
    })),
  );
}

void test(
  "a queued rule runs fill through mock ACP and persists receipts under the queue run ID",
  { timeout: 15000 },
  () =>
    withRoot(async () => {
      let doc = "";
      const { k } = prodKernel(crypto.randomUUID(), () => doc);
      try {
        await k.start();
        await k.use(queue, queueUnrelatedEvents);
        doc = await seedDoc(k);
        await k.use(operations, async (ops) => {
          const run = await queueFill(ops.forWeb?.() ?? ops);
          await verifyManualAudit(ops, run);
          const detail = await waitForRun(ops, run.runId);
          assert.equal(detail.run.status, "completed");
          assert.deepEqual(detail.progress?.find((event) => event.kind === "usage")?.value, {
            status: "complete",
            totalTokens: 12,
          });
          const status = await fill.status.call(ops, { runId: run.runId });
          assert.equal(graphRow.safeParse(status.report).data?.status, "completed");
          const { items } = await eventsListOperation.call(ops, { topic: "operation.receipt" });
          const writes = items.map(({ payload }) => graphRow.parse(payload)).filter(({ runId }) => runId === run.runId);
          assert.ok(writes.some((item) => item.operation === fill.dispatch.name && item.automationId === run.ruleId));
          assert.ok(writes.some((item) => item.operation === serviceBatch.name && item.outcome === "committed"));
        });
      } finally {
        await k.stop();
      }
    }),
);

async function waitForRuleRuns(ops: Operations, ids: readonly string[]) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    const { items } = await automation.listRuns.call(ops, {});
    if (ids.every((id) => items.some((run) => run.ruleId === id && run.status === "completed"))) return items;
    await Bun.sleep(50);
  }
  assert.fail(JSON.stringify({ ids, runs: await automation.listRuns.call(ops, {}) }));
}

void test("PostgreSQL rules react to committed graph events and cron without a manual start", { timeout: 30000 }, () =>
  withRoot(async () => {
    const ws = crypto.randomUUID();
    const { k } = prodKernel(ws, () => "", false, ["workspace.read", "workspace.write"]);
    try {
      await k.start();
      await k.use(operations, async (ops) => {
        await browserWorkspaceOps.create.call(ops, {
          name: `Auto Fill ${ws.slice(0, 8)}`,
          plugins: ["graph", "service"],
        });
        const ids: string[] = [];
        for (const trigger of [{ topic: "entity.created" }, { cron: "*/2 * * * * *", timeZone: "UTC" }]) {
          const result = await createAutomationRule.call(ops, {
            name: "Check fill status",
            trigger,
            enabled: true,
            operation: fill.status.name,
            input: {},
          });
          ids.push(result.value.ruleId);
        }
        await fill.upsertService.call(ops, { name: "Trigger fixture", requestId: "trigger-fixture" });
        const results = await waitForRuleRuns(ops, ids);
        assert.ok(results.every((run) => ids.includes(run.ruleId)));
        const scheduled = results.find((run) => run.trigger?.kind === "schedule");
        assert.ok(scheduled?.trigger?.kind === "schedule");
        assert.equal(scheduled.trigger.timeZone, "UTC");
        const scheduledAt = scheduled.trigger.scheduledAt;
        assert.ok(typeof scheduledAt === "string");
        assert.ok(Date.parse(scheduled.startedAt) >= Date.parse(scheduledAt));
        for (const id of ids) {
          const { rule } = await automation.getRule.call(ops, { id });
          await deleteAutomationRule.call(ops, { id, revision: rule.revision });
        }
      });
    } finally {
      await k.stop();
    }
  }),
);
