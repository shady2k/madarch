import assert from "node:assert/strict";
import { test } from "node:test";
import { GRAPH_EVENTS } from "../packages/contracts/graph/src/index.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { createPostgresAutomationStorage } from "../plugins/storage/automation/src/index.ts";
import { createPostgresOperationReceipts } from "../plugins/storage/operation-receipts/src/index.ts";
import { createWebhooks } from "../plugins/interface/webhooks/src/index.ts";
import { withAutostartStatus } from "../plugins/platform/automation-operations/src/rule-operations.ts";
import type { AutomationRule } from "../packages/contracts/automation/src/index.ts";

const EXPECTED_GRAPH_TOPICS = [
  "entity.created",
  "entity.updated",
  "entity.deleted",
  "relation.created",
  "relation.updated",
  "relation.deleted",
  "graph.supported",
  "graph.revoked",
];

function assertLocalizedEvent(event: (typeof GRAPH_EVENTS)[number]) {
  assert.equal(event.slot, "event");
  assert.ok(event.locales?.en.title, `missing en title for ${event.id ?? "?"}`);
  assert.ok(event.locales?.ru?.title, `missing ru title for ${event.id ?? "?"}`);
}

void test("system.graph declares all 8 graph events with en/ru locales including relation.updated", () => {
  const plugin = createGraph();
  const declared = plugin.manifest.provides.flatMap((cap) => cap.extensions ?? []);
  assert.deepEqual(
    declared.map((e) => e.id).sort(),
    [...EXPECTED_GRAPH_TOPICS].sort(),
  );
  assert.equal(declared.length, GRAPH_EVENTS.length);
  for (const event of declared) assertLocalizedEvent(event);
  const relationUpdated = declared.find((e) => e.id === "relation.updated");
  assert.equal(relationUpdated?.locales?.ru?.title, "Порядок связей изменён");
});

void test("storage and webhooks plugins declare their emitted events in manifests", () => {
  const autoEvents = createPostgresAutomationStorage().manifest.provides.flatMap((c) => c.extensions ?? []);
  assert.ok(autoEvents.some((e) => e.slot === "event" && e.id === "automation.queued" && e.triggerable === false));

  const receiptEvents = createPostgresOperationReceipts().manifest.provides.flatMap((c) => c.extensions ?? []);
  assert.ok(receiptEvents.some((e) => e.slot === "event" && e.id === "operation.receipt" && e.triggerable === false));

  const webhookEvents = createWebhooks({
    routes: {},
    subscriptions: [],
    journal: true,
    workspaceEnabled: () => true,
  }).manifest.provides.flatMap((c) => c.extensions ?? []);
  assert.ok(webhookEvents.some((e) => e.slot === "event" && e.id === "webhook.received" && e.triggerable === true));
});

void test("withAutostartStatus preserves enabled=true and marks blocked when event is missing or non-triggerable", () => {
  const rule: AutomationRule = {
    workspaceId: "ws-1",
    ruleId: "rule-1",
    revision: "rev-1",
    principalId: "user-1",
    name: "On entity created",
    enabled: true,
    trigger: { topic: "entity.created" },
    operation: "task.list",
    permissions: [],
  };

  const active = withAutostartStatus(rule, () => [{ topic: "entity.created", triggerable: true }]);
  assert.equal(active.enabled, true);
  assert.equal(active.autostartBlocked, undefined);

  const missing = withAutostartStatus(rule, () => []);
  assert.equal(missing.enabled, true);
  assert.equal(missing.autostartBlocked, true);
  assert.match(missing.autostartBlockedReason ?? "", /not registered/i);

  const nonTriggerable = withAutostartStatus(rule, () => [{ topic: "entity.created", triggerable: false }]);
  assert.equal(nonTriggerable.enabled, true);
  assert.equal(nonTriggerable.autostartBlocked, true);
  assert.match(nonTriggerable.autostartBlockedReason ?? "", /not triggerable/i);
});
