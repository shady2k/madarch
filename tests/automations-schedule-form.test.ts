import { graphRow } from "../packages/contracts/graph/src/index.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { UiComponentContext } from "../packages/contracts/ui/src/index.ts";
import {
  clickButton,
  flush,
  makeContext,
  makeRule,
  mountAutomations,
  repliesInvoke,
  type AutomationCall,
  setInputValue,
  setSelectValue,
} from "./automations-workflow-harness.ts";
import { previewAutomationSchedule } from "../plugins/platform/automation-operations/src/rule-operations.ts";
import { SharedReact } from "./ui-platform-widgets.ts";

const wait = async (ms: number) => {
  await SharedReact.act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
};
const click = async (element: HTMLElement) => {
  await SharedReact.act(async () => {
    element.click();
    await Promise.resolve();
  });
};

function scheduleInvoke(calls: AutomationCall[]): UiComponentContext["invoke"] {
  const base = repliesInvoke(
    {
      "workspace.current": { workspace: { timeZone: "Europe/Moscow" } },
      "connections.list": { items: [] },
      "automation.rule.list": { items: [makeRule({ manual: true })] },
      "automation.run.list": { items: [] },
      "automation.rule.update": { outcome: "committed" },
    },
    calls,
  );
  return (name, input, signal) => {
    if (name !== previewAutomationSchedule.name) return base(name, input, signal);
    const row = graphRow.parse(input);
    calls.push({ op: name, input: row });
    const { cron } = row;
    const occurrence = cron === "0 9 * * 1-5" ? "2027-01-04T06:00:00.000Z" : "2027-01-04T07:00:00.000Z";
    return Promise.resolve({ occurrences: [occurrence] });
  };
}

async function openSchedule(host: HTMLElement) {
  await flush();
  const trigger = host.querySelector<HTMLSelectElement>('select[aria-label="Trigger"]');
  assert.ok(trigger);
  await setSelectValue(trigger, "schedule");
}

const cronInput = (host: HTMLElement) => host.querySelector<HTMLInputElement>('input[placeholder="0 9 * * 1-5"]');
const previewOf = (host: HTMLElement) => host.querySelector('[data-testid="schedule-preview"]');
const submitOf = (host: HTMLElement) => host.querySelector<HTMLButtonElement>('form button[type="submit"]');

void test("schedule preview clears on empty cron and shows loading instead of stale runs", async () => {
  const calls: AutomationCall[] = [];
  const host = await mountAutomations(
    makeContext(["automations", "fill-from-sources", "settings"], scheduleInvoke(calls)),
  );
  try {
    await openSchedule(host);
    assert.equal(previewOf(host), null);
    assert.equal(submitOf(host)?.disabled, true);
    await clickButton(host, /Weekdays/);
    assert.ok(previewOf(host));
    await wait(300);
    await flush();
    assert.equal(host.querySelector("time")?.getAttribute("datetime"), "2027-01-04T06:00:00.000Z");
    const cron = cronInput(host);
    assert.ok(cron);
    await setInputValue(cron, "");
    await flush();
    assert.equal(previewOf(host), null);
    assert.equal(host.querySelector("time"), null);
    const emptyCron = cronInput(host);
    assert.ok(emptyCron);
    await setInputValue(emptyCron, "0 10 * * 1-5");
    await flush();
    const pending = previewOf(host);
    assert.ok(pending);
    assert.equal(pending.querySelector("time"), null);
    assert.match(pending.textContent, /Loading…/);
    await wait(300);
    await flush();
    assert.equal(host.querySelector("time")?.getAttribute("datetime"), "2027-01-04T07:00:00.000Z");
  } finally {
    host.remove();
  }
});

void test("clearing all weekdays clears the cron schedule and disables save", async () => {
  const calls: AutomationCall[] = [];
  const host = await mountAutomations(
    makeContext(["automations", "fill-from-sources", "settings"], scheduleInvoke(calls)),
  );
  try {
    await openSchedule(host);
    await clickButton(host, /Weekdays/);
    await flush();
    for (const day of ["Mon", "Tue", "Wed", "Thu", "Fri"]) {
      const label = [...host.querySelectorAll("label")].find((item) => item.textContent.trim() === day);
      const box = label?.querySelector<HTMLInputElement>('input[type="checkbox"]');
      assert.ok(box);
      await click(box);
    }
    const cron = cronInput(host);
    assert.ok(cron);
    assert.equal(cron.value, "");
    assert.equal(cron.getAttribute("aria-invalid"), "true");
    assert.equal(document.activeElement, cron);
    const alert = host.querySelector('[role="alert"]');
    assert.ok(alert);
    assert.match(alert.textContent, /Enter a schedule/);
    assert.match(host.textContent, /Example: 0 9 \* \* 1-5/);
    assert.equal(submitOf(host)?.disabled, true);
    assert.equal(previewOf(host), null);
    assert.equal(calls.filter((call) => call.op === previewAutomationSchedule.name).length, 0);
  } finally {
    host.remove();
  }
});
