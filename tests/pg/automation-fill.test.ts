import assert from "node:assert/strict";
import { test } from "node:test";
import type { AutomationRun } from "../../packages/contracts/automation/src/index.ts";
import { operations, type Operations } from "../../packages/contracts/operations/src/index.ts";
import { queue, type Queue } from "../../packages/contracts/queue/src/index.ts";
import { seedDoc, withRoot } from "../ai-acp-accept-fx.ts";
import { prodKernel } from "./operation-receipts-fx.ts";

async function waitForRun(ops: Operations, runId: string) {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    const detail = (await ops.invoke("automation.run.get", { id: runId })) as {
      run: AutomationRun;
      progress: ReadonlyArray<{ kind: string; value: unknown }>;
    };
    if (detail.run.finishedAt) return detail;
    await Bun.sleep(50);
  }
  assert.fail("Worker did not persist a terminal status");
}

async function queueFill(ops: Operations) {
  const rule = (await ops.invoke("automation.rule.create", {
    name: "Fill",
    trigger: { manual: true },
    enabled: true,
    operation: "fill.run",
    input: { source: { kind: "git-repo", revision: "HEAD" }, producers: ["agent"] },
  })) as { value: { ruleId: string; revision: string } };
  const input = { id: rule.value.ruleId, revision: rule.value.revision };
  await assert.rejects(() => ops.invoke("automation.run.start", { ...input, actor: { id: "forged" }, via: "mcp" }));
  const queued = (await ops.invoke("automation.run.start", input)) as { value: AutomationRun };
  assert.equal(queued.value.status, "queued");
  return queued.value;
}

async function verifyManualAudit(ops: Operations, run: AutomationRun) {
  type AuditView = {
    actor: { id: string; name: string };
    via: string;
    causedBy?: { eventId: string };
    effectivePrincipal?: unknown;
  };
  type Entry = { id: string; summary: string; audit?: AuditView };
  const list = async (query: object) => (await ops.invoke("events.list", query)) as { items: Entry[] };
  const {
    items: [queued],
  } = await list({ topic: "automation.queued", entityId: run.runId });
  assert.ok(queued?.audit);
  assert.equal(queued.audit.actor.name, "Fill");
  assert.equal(queued.audit.via, "automation:manual");
  assert.equal(queued.audit.effectivePrincipal, undefined);
  const id = queued.audit.causedBy?.eventId;
  assert.ok(id);
  const {
    items: [root],
  } = await list({ id });
  assert.ok(root?.audit);
  assert.equal(root.audit.actor.id, "pg-auto-actor");
  assert.equal(root.audit.via, "web");
}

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
          assert.deepEqual(detail.progress.find((event) => event.kind === "usage")?.value, {
            status: "complete",
            totalTokens: 12,
          });
          const status = (await ops.invoke("fill.status", { runId: run.runId })) as {
            report?: { status?: string };
          };
          assert.equal(status.report?.status, "completed");
          const { items } = (await ops.invoke("events.list", { topic: "operation.receipt" })) as {
            items: Array<{ payload: Record<string, unknown> }>;
          };
          const writes = items.filter(({ payload }) => payload.runId === run.runId).map(({ payload }) => payload);
          assert.ok(writes.some((item) => item.operation === "fill.run" && item.automationId === run.ruleId));
          assert.ok(writes.some((item) => item.operation === "service.upsert-batch" && item.outcome === "committed"));
        });
      } finally {
        await k.stop();
      }
    }),
);

async function waitForRuleRuns(ops: Operations, ids: readonly string[]) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    const { items } = (await ops.invoke("automation.run.list", {})) as { items: AutomationRun[] };
    if (ids.every((id) => items.some((run) => run.ruleId === id && run.status === "completed"))) return items;
    await Bun.sleep(50);
  }
  assert.fail(JSON.stringify({ ids, runs: await ops.invoke("automation.run.list", {}) }));
}

void test("PostgreSQL rules react to committed graph events and cron without a manual start", { timeout: 30000 }, () =>
  withRoot(async () => {
    const ws = crypto.randomUUID();
    const { k } = prodKernel(ws, () => "", false, ["workspace.read", "workspace.write"]);
    try {
      await k.start();
      await k.use(operations, async (ops) => {
        await ops.invoke("workspace.create", { name: `Auto Fill ${ws.slice(0, 8)}`, plugins: ["graph", "service"] });
        const ids: string[] = [];
        for (const trigger of [{ topic: "entity.created" }, { cron: "*/2 * * * * *", timeZone: "UTC" }]) {
          const result = (await ops.invoke("automation.rule.create", {
            name: "Check fill status",
            trigger,
            enabled: true,
            operation: "fill.status",
            input: {},
          })) as { value: { ruleId: string } };
          ids.push(result.value.ruleId);
        }
        await ops.invoke("service.upsert", { name: "Trigger fixture", requestId: "trigger-fixture" });
        const results = await waitForRuleRuns(ops, ids);
        assert.ok(results.every((run) => ids.includes(run.ruleId)));
        const scheduled = results.find((run) => run.trigger?.kind === "schedule");
        assert.ok(scheduled?.trigger?.kind === "schedule");
        assert.equal(scheduled.trigger.timeZone, "UTC");
        assert.ok(Date.parse(scheduled.startedAt) >= Date.parse(scheduled.trigger.scheduledAt));
        for (const id of ids) {
          const { rule } = (await ops.invoke("automation.rule.get", { id })) as { rule: { revision: string } };
          await ops.invoke("automation.rule.delete", { id, revision: rule.revision });
        }
      });
    } finally {
      await k.stop();
    }
  }),
);
