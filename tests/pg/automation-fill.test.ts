import assert from "node:assert/strict";
import { test } from "node:test";
import type { AutomationRun } from "../../packages/contracts/automation/src/index.ts";
import { operations, type Operations } from "../../packages/contracts/operations/src/index.ts";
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
    trigger: { topic: "manual" },
    enabled: true,
    operation: "fill.run",
    input: { source: { kind: "git-repo" }, producers: ["agent"] },
  })) as { value: { ruleId: string; revision: string } };
  const queued = (await ops.invoke("automation.run.start", {
    id: rule.value.ruleId,
    revision: rule.value.revision,
  })) as { value: AutomationRun };
  assert.equal(queued.value.status, "queued");
  return queued.value;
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
        doc = await seedDoc(k);
        await k.use(operations, async (ops) => {
          const run = await queueFill(ops);
          const detail = await waitForRun(ops, run.runId);
          assert.equal(detail.run.status, "completed");
          assert.deepEqual(detail.progress.find((event) => event.kind === "usage")?.value, {
            status: "complete",
            totalTokens: 12,
          });
          const { items } = (await ops.invoke("events.list", { topic: "operation.receipt" })) as {
            items: Array<{ payload: Record<string, unknown> }>;
          };
          const writes = items.filter(({ payload }) => payload.runId === run.runId).map(({ payload }) => payload);
          assert.ok(writes.some((item) => item.operation === "fill.run" && item.automationId === run.ruleId));
          assert.ok(writes.some((item) => item.operation === "service.upsert" && item.outcome === "committed"));
        });
      } finally {
        await k.stop();
      }
    }),
);
