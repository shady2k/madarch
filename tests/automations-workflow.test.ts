import assert from "node:assert/strict";
import { test } from "node:test";
import {
  flush,
  makeContext,
  makeRule,
  mountAutomations,
  repliesInvoke,
  clickButton,
  setSelectValue,
} from "./automations-workflow-harness.ts";

void test("list rows localize operations, show manual state, and link typed workflows to the run form", async () => {
  const manual = makeRule({ manual: true }, "Manual workflow", "manual");
  const invoke = repliesInvoke({
    "automation.rule.list": { items: [manual, makeRule({ topic: "source.changed" })] },
    "automation.run.list": { items: [] },
  });
  const host = await mountAutomations(makeContext(["automations"], invoke));
  try {
    assert.doesNotMatch(host.textContent, /fill\.run/);
    assert.match(host.textContent, /Manual|Вручную/);
    assert.match(host.textContent, /source\.changed/);
    assert.match(host.textContent, /Run fill|Запуск заполнения/);
    const links = [...host.querySelectorAll<HTMLAnchorElement>('a[href$="/run"]')];
    assert.equal(links.length, 2);
    assert.ok(links.some((link) => link.getAttribute("href") === "#automations/manual/run"));
    assert.ok(links.some((link) => link.getAttribute("href") === "#automations/fill-from-sources/run"));
    for (const link of links) assert.match(link.textContent, /Run|Запустить/);
  } finally {
    host.remove();
  }
});

async function assertRunForm(host: HTMLElement) {
  await flush();
  assert.match(host.textContent, /Fill from sources/);
  assert.doesNotMatch(host.textContent, /Run history|Workflow settings/);
  assert.doesNotMatch(host.textContent, /Trigger:/);
  assert.match(host.textContent, /Connect source|Подключить источник/);
  const submit = host.querySelector<HTMLButtonElement>('button[type="submit"]');
  assert.ok(submit);
  assert.equal(submit.disabled, true);
  assert.equal(host.querySelector('input[type="text"]'), null);
}
async function assertSettingsForm(host: HTMLElement, calls: { op: string; input: unknown }[]) {
  await flush();
  assert.match(host.textContent, /Workflow settings/);
  const trigger = host.querySelector<HTMLSelectElement>('select[aria-label="Trigger"]');
  assert.ok(trigger);
  await setSelectValue(trigger, "schedule");
  assert.match(host.textContent, /Europe\/Moscow/);
  await clickButton(host, /Weekdays|По будням/);
  await flush();
  const preview = calls.find((call) => call.op === "automation.schedule.preview");
  assert.deepEqual(preview?.input, { cron: "0 9 * * 1-5", timeZone: "Europe/Moscow", count: 5 });
  assert.match(host.textContent, /Next runs|Ближайшие запуски/);
  const submit = host.querySelector<HTMLFormElement>("form");
  assert.ok(submit);
  await clickButton(host, /^Save$|^Сохранить$/);
  const saved = calls.find((call) => call.op === "automation.rule.update");
  assert.deepEqual((saved?.input as { trigger?: unknown } | undefined)?.trigger, {
    cron: "0 9 * * 1-5",
    timeZone: "Europe/Moscow",
  });
}
void test("typed workflow route splits the clean run form and workflow settings", async () => {
  const calls: { op: string; input: unknown }[] = [];
  const invoke = repliesInvoke(
    {
      "workspace.current": { workspace: { timeZone: "Europe/Moscow" } },
      "connections.list": { items: [] },
      "automation.rule.list": { items: [makeRule({ manual: true })] },
      "automation.run.list": { items: [] },
      "automation.schedule.preview": { occurrences: ["2027-01-04T06:00:00.000Z"] },
      "automation.rule.update": { outcome: "committed" },
    },
    calls,
  );
  const run = await mountAutomations(makeContext(["automations", "fill-from-sources", "run"], invoke));
  try {
    await assertRunForm(run);
  } finally {
    run.remove();
  }
  calls.length = 0;
  const settings = await mountAutomations(makeContext(["automations", "fill-from-sources", "settings"], invoke));
  try {
    await assertSettingsForm(settings, calls);
  } finally {
    settings.remove();
  }
});
