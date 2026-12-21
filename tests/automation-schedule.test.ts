import { test } from "node:test";
import assert from "node:assert/strict";
import { nextOccurrence } from "../plugins/platform/automation/src/schedule.ts";
import { createMemoryQueue } from "../plugins/queue/pg-boss/src/index.ts";

void test("a scheduled delivery follows local time across the daylight-saving boundary", async () => {
  const rule = {
    revision: "1",
    authority: {
      workspaceId: "alpha",
      ruleId: "scheduled",
      principalId: "fixture",
      runId: "scheduled-1",
      runPrincipal: {
        runId: "scheduled-1",
        workspaceId: "alpha",
        automationId: "scheduled",
        principalId: "fixture",
        expiresAt: "2027-01-01T00:00:00.000Z",
        allowedOperations: ["fixture.read"],
        writeOperations: [],
      },
    },
    permissions: ["read"],
    operation: "fixture.read",
    trigger: { cron: "0 9 * * *", timeZone: "America/New_York" },
  };
  const before = nextOccurrence(rule, new Date("2026-03-07T00:00:00Z"));
  const after = nextOccurrence(rule, new Date("2026-03-08T00:00:00Z"));
  assert.equal(before?.notBefore, "2026-03-07T14:00:00.000Z");
  assert.equal(after?.notBefore, "2026-03-08T13:00:00.000Z");
  assert.ok(after.notBefore);
  const { queue, drain } = createMemoryQueue();
  const seen: string[] = [];
  queue.consume("automation", (delivery) => {
    seen.push(delivery.event.workspaceId);
    return Promise.resolve();
  });
  await queue.enqueue([after, after]);
  const due = Date.parse(after.notBefore);
  await drain(due - 1);
  assert.deepEqual(seen, []);
  await drain(due);
  assert.deepEqual(seen, ["alpha"]);
});
