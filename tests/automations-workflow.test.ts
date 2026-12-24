import assert from "node:assert/strict";
import { test } from "node:test";
import {
  flush,
  makeContext,
  makeRule,
  mountAutomations,
  repliesInvoke,
  clickButton,
  setInputValue,
  setSelectValue,
} from "./automations-workflow-harness.ts";
import { SharedReact } from "./ui-platform-widgets.ts";
const wait = async (ms: number) => {
  await SharedReact.act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
};

void test("list rows localize operations, show manual state, and link typed workflows to the run form", async () => {
  const manual = makeRule({ manual: true }, "Manual workflow", "manual");
  const invoke = repliesInvoke({
    "automation.rule.list": { items: [manual, makeRule({ topic: "source.changed" })] },
    "automation.run.list": { items: [] },
  });
  const host = await mountAutomations(makeContext(["automations"], invoke));
  try {
    assert.doesNotMatch(host.textContent, /fill\.run/);
    assert.match(host.textContent, /Manual → Run fill/);
    assert.match(host.textContent, /source\.changed/);
    assert.match(host.textContent, /Run fill|Запуск заполнения/);
    const links = [...host.querySelectorAll<HTMLAnchorElement>('a[href$="/run"]')];
    assert.equal(links.length, 2);
    assert.ok(links.some((link) => link.getAttribute("href") === "#automations/manual/run"));
    assert.ok(links.some((link) => link.getAttribute("href") === "#automations/fill-from-sources/run"));
    for (const link of links) assert.match(link.textContent, /Run|Запустить/);
    const search = host.querySelector<HTMLInputElement>('input[type="search"]');
    assert.ok(search);
    await setInputValue(search, "Run fill");
    await flush();
    assert.equal(host.querySelectorAll('a[href$="/run"]').length, 2);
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
  const kindBox = host.querySelector<HTMLInputElement>('input[aria-label="Tasks"]');
  assert.ok(kindBox);
  const order = [...(submit.closest("form")?.querySelectorAll('button[type="submit"], input[type="checkbox"]') ?? [])];
  assert.equal(order[0], submit);
  assert.match(host.textContent, /Tasks/);
  assert.match(host.textContent, /R&D/);
  assert.doesNotMatch(host.textContent, /Entities|Сущности/);
  assert.doesNotMatch(host.textContent, /RAW_SPACE/);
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
  await wait(300);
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
void test("typed run form groups entity types by catalog area and selects a category", async () => {
  const calls: { op: string; input: unknown }[] = [];
  const invoke = repliesInvoke(
    {
      "connections.list": { items: [] },
      "automation.rule.list": { items: [makeRule({ manual: true })] },
      "automation.run.list": { items: [] },
      "automation.run.start": { outcome: "committed" },
    },
    calls,
  );
  const host = await mountAutomations(makeContext(["automations", "fill-from-sources", "run"], invoke));
  try {
    await flush();
    const tasksGroup = host.querySelector<HTMLInputElement>('[data-testid="plugin-directory-group-tasks"]');
    const rndGroup = host.querySelector<HTMLInputElement>('[data-testid="plugin-directory-group-rnd"]');
    assert.ok(tasksGroup);
    assert.ok(rndGroup);
    assert.equal(tasksGroup.checked, true);
    assert.equal(rndGroup.checked, true);
    assert.match(host.textContent, /R&D/);
    await SharedReact.act(async () => {
      rndGroup.click();
      await Promise.resolve();
    });
    assert.equal(rndGroup.checked, false);
    const adr = host.querySelector<HTMLInputElement>('input[aria-label="ADRs"]');
    assert.equal(adr?.checked, false);
    const task = host.querySelector<HTMLInputElement>('input[aria-label="Tasks"]');
    assert.equal(task?.checked, true);
    await SharedReact.act(async () => {
      rndGroup.click();
      await Promise.resolve();
    });
    assert.equal(rndGroup.checked, true);
    assert.equal(host.querySelector<HTMLInputElement>('input[aria-label="ADRs"]')?.checked, true);
  } finally {
    host.remove();
  }
});

void test("typed run form disables the type catalog when the rule is paused", async () => {
  const invoke = repliesInvoke({
    "connections.list": { items: [] },
    "automation.rule.list": { items: [{ ...makeRule({ manual: true }), enabled: false }] },
    "automation.run.list": { items: [] },
  });
  const host = await mountAutomations(makeContext(["automations", "fill-from-sources", "run"], invoke));
  try {
    await flush();
    const kindBox = host.querySelector<HTMLInputElement>('input[aria-label="Tasks"]');
    assert.ok(kindBox);
    assert.equal(kindBox.disabled, true);
    const group = host.querySelector<HTMLInputElement>('[data-testid="plugin-directory-group-tasks"]');
    assert.equal(group?.disabled, true);
    const selectAll = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent === "Select all",
    );
    assert.equal(selectAll?.disabled, true);
  } finally {
    host.remove();
  }
});
