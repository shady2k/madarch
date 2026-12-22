import { test } from "node:test";
import assert from "node:assert/strict";
import { nextOccurrence } from "../plugins/platform/automation/src/triggers.ts";
import { createMemoryQueue } from "../plugins/queue/pg-boss/src/index.ts";

void test("a scheduled delivery follows local time across the daylight-saving boundary", async () => {
  const rule = {
    revision: "1",
    workspaceId: "alpha",
    ruleId: "scheduled",
    principalId: "fixture",
    name: "Morning",
    enabled: true,
    permissions: ["read"],
    operation: "fixture.read",
    trigger: { cron: "0 9 * * *", timeZone: "America/New_York" },
  };
  const before = nextOccurrence(rule, "2026-03-07T00:00:00Z");
  const after = nextOccurrence(rule, "2026-03-08T00:00:00Z");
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
