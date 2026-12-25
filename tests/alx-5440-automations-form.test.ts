import assert from "node:assert/strict";
import { test } from "node:test";
import {
  clickButton,
  flush,
  makeContext,
  makeRule,
  mountAutomations,
  repliesInvoke,
  setInputValue,
  setSelectValue,
} from "./automations-workflow-harness.ts";

function settingsInvoke(calls: { op: string; input: unknown }[]) {
  return repliesInvoke(
    {
      "workspace.current": { workspace: { timeZone: "Europe/Moscow" } },
      "connections.list": { items: [] },
      "automation.rule.list": { items: [makeRule({ manual: true })] },
      "automation.run.list": { items: [] },
      "automation.rule.update": { outcome: "committed" },
    },
    calls,
  );
}
async function openEventTopic(host: HTMLElement): Promise<HTMLInputElement> {
  await flush();
  const trigger = host.querySelector<HTMLSelectElement>('select[aria-label="Trigger"]');
  assert.ok(trigger);
  await setSelectValue(trigger, "event");
  await flush();
  const topic = host.querySelector<HTMLInputElement>('input[placeholder="source.changed"]');
  assert.ok(topic);
  return topic;
}
function assertTopicError(topic: HTMLInputElement): HTMLElement {
  const field = topic.closest<HTMLElement>(".ui-form-field");
  assert.ok(field);
  assert.match(field.textContent, /Event topic that starts the rule/);
  assert.match(field.textContent, /Enter an event topic/);
  assert.equal(topic.getAttribute("aria-invalid"), "true");
  const describedBy = topic.getAttribute("aria-describedby");
  assert.ok(describedBy);
  for (const id of describedBy.split(" ")) assert.ok(document.getElementById(id));
  assert.equal(document.activeElement, topic);
  return field;
}

void test("event trigger without topic variants shows hint, error, focus, and saves entered topic", async () => {
  const calls: { op: string; input: unknown }[] = [];
  const host = await mountAutomations(
    makeContext(["automations", "fill-from-sources", "settings"], settingsInvoke(calls)),
  );
  try {
    const topic = await openEventTopic(host);
    const field = assertTopicError(topic);
    const submit = host.querySelector<HTMLButtonElement>('form button[type="submit"]');
    assert.ok(submit);
    assert.equal(submit.disabled, true);
    await setInputValue(topic, "source.changed");
    await flush();
    assert.equal(topic.getAttribute("aria-invalid"), null);
    assert.doesNotMatch(field.textContent, /Enter an event topic/);
    assert.equal(submit.disabled, false);
    await clickButton(host, /^Save$/);
    const saved = calls.find((call) => call.op === "automation.rule.update");
    assert.deepEqual((saved?.input as { trigger?: unknown } | undefined)?.trigger, { topic: "source.changed" });
    assert.equal((saved?.input as { name?: unknown } | undefined)?.name, "Fill from sources");
  } finally {
    host.remove();
  }
});
