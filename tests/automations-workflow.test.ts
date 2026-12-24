import assert from "node:assert/strict";
import { installLocalization, localization, type Localization } from "../packages/contracts/i18n/src/index.ts";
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

void test("list rows localize operations, show manual state, and filter rules by trigger label", async () => {
  const manual = makeRule({ manual: true }, "Manual workflow", "manual");
  const invoke = repliesInvoke({
    "automation.rule.list": { items: [manual, makeRule({ topic: "source.changed" })] },
    "automation.run.list": { items: [] },
  });
  const host = await mountAutomations(makeContext(["automations"], invoke));
  try {
    assert.doesNotMatch(host.textContent, /fill\.run/);
    assert.match(host.textContent, /Manual → Run fill/);
    assert.match(host.textContent, /On event → Run fill/);
    assert.match(host.textContent, /Run fill|Запуск заполнения/);
    assert.equal(host.querySelectorAll('[role="switch"]').length, 2);
    const search = host.querySelector<HTMLInputElement>('input[type="search"]');
    assert.ok(search);
    await setInputValue(search, "On event");
    await flush();
    assert.equal(host.querySelectorAll('[role="switch"]').length, 1);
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
  assert.match(host.textContent, /Entities/);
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
    const selectAll = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent === "Select all",
    );
    assert.equal(selectAll?.disabled, true);
  } finally {
    host.remove();
  }
});

const makeLocale = (lang: "en" | "ru"): Localization => ({
  language: () => lang,
  languages: () => ["en", "ru"],
  select: () => undefined,
  subscribe: () => () => undefined,
  translate: (_ns, dictionaries, key, values) => {
    let text = dictionaries[lang]?.[key] ?? dictionaries.en?.[key] ?? key;
    for (const [name, value] of Object.entries(values ?? {})) text = text.replaceAll(`{{${name}}}`, String(value));
    return text;
  },
});
const localizedRule = (trigger: unknown = { manual: true }) => ({
  ...makeRule(trigger),
  titles: { en: "Fill from sources", ru: "Заполнение из источников" },
});
const localizedRun = {
  runId: "run-1",
  ruleId: "fill-from-sources",
  name: "Fill from sources",
  status: "completed",
  startedAt: "2026-12-21T11:18:00Z",
};
void test("run rows, history filters, and search use the localized workflow title", async () => {
  const previous = localization();
  installLocalization(makeLocale("ru"));
  const invoke = repliesInvoke({
    "automation.rule.list": { items: [localizedRule()] },
    "automation.run.list": { items: [localizedRun] },
  });
  const host = await mountAutomations(makeContext(["automations"], invoke));
  try {
    await flush();
    assert.match(host.textContent, /Заполнение из источников/);
    assert.doesNotMatch(host.textContent, /Fill from sources/);
    const search = host.querySelector<HTMLInputElement>('input[type="search"]');
    assert.ok(search);
    await setInputValue(search, "Заполнение из источников");
    await flush();
    assert.match(host.textContent, /1 из 1/);
    const runsTab = host.querySelectorAll<HTMLElement>('[role="tab"]')[1];
    assert.ok(runsTab);
    await SharedReact.act(async () => {
      runsTab.click();
      await Promise.resolve();
    });
    await flush();
    assert.match(host.textContent, /Заполнение из источников/);
    assert.doesNotMatch(host.textContent, /Fill from sources/);
    const runSearch = host.querySelector<HTMLInputElement>('input[type="search"]');
    assert.ok(runSearch);
    await setInputValue(runSearch, "Заполнение из источников");
    await flush();
    assert.match(host.textContent, /1 из 1/);
  } finally {
    host.remove();
    installLocalization(previous);
  }
});
void test("workflow route publishes a localized human-readable tab title", async () => {
  const previous = localization();
  installLocalization(makeLocale("ru"));
  const titles: Record<string, string> = {};
  const invoke = repliesInvoke({
    "workspace.current": { workspace: { timeZone: "Europe/Moscow" } },
    "connections.list": { items: [] },
    "automation.rule.list": { items: [localizedRule()] },
    "automation.run.list": { items: [localizedRun] },
  });
  const ctx = {
    ...makeContext(["automations", "fill-from-sources", "run"], invoke),
    setPageTitle: (key: string, title: string) => {
      titles[key] = title;
    },
    clearPageTitle: (key: string) => {
      Reflect.deleteProperty(titles, key);
    },
  };
  const host = await mountAutomations(ctx);
  try {
    await flush();
    assert.equal(titles["#automations/fill-from-sources/run"], "Заполнение из источников · Параметры запуска");
    host.remove();
    assert.equal(titles["#automations/fill-from-sources/run"], "Заполнение из источников · Параметры запуска");
  } finally {
    host.remove();
    installLocalization(previous);
  }
});
void test("workflow history shows the localized rule title for runs", async () => {
  const previous = localization();
  installLocalization(makeLocale("ru"));
  const invoke = repliesInvoke({
    "automation.rule.list": { items: [localizedRule()] },
    "automation.run.list": { items: [localizedRun] },
  });
  const host = await mountAutomations(makeContext(["automations", "fill-from-sources"], invoke));
  try {
    await flush();
    assert.match(host.textContent, /История запусков/);
    assert.match(host.textContent, /Заполнение из источников/);
    assert.doesNotMatch(host.textContent, /Fill from sources/);
  } finally {
    host.remove();
    installLocalization(previous);
  }
});

async function openRunsTab(host: HTMLElement) {
  const tab = host.querySelectorAll<HTMLElement>('[role="tab"]')[1];
  assert.ok(tab);
  await SharedReact.act(() => {
    tab.click();
  });
}

function assertRunDetailsHeader(host: HTMLElement) {
  assert.match(host.querySelector("h1")?.textContent ?? "", /run details/i);
  assert.ok(host.querySelector('a[href="#automations/fill-from-sources"]'));
}

for (const route of [
  ["automations"],
  ["automations", "fill-from-sources"],
  ["automations", "fill-from-sources", "runs", "run-7"],
]) {
  void test(`shared run events refresh ${route.join("/")}`, async () => {
    let status = "running";
    const run = () => ({ runId: "run-7", ruleId: "fill-from-sources", name: "Fill from sources", status });
    const listeners = new Map<string, ((payload: unknown) => void)[]>();
    const invoke: ReturnType<typeof repliesInvoke> = (name) => {
      if (name === "automation.run.list") return Promise.resolve({ items: [run()] });
      if (name === "automation.run.get") return Promise.resolve({ run: run(), progress: [] });
      if (name === "automation.rule.list") return Promise.resolve({ items: [makeRule({ manual: true })] });
      return Promise.resolve({});
    };
    const host = await mountAutomations({
      ...makeContext(route, invoke),
      subscribeEvent: (topic, version, callback) => {
        assert.equal(version, "1.0.0");
        const callbacks = listeners.get(topic) ?? [];
        callbacks.push(callback);
        listeners.set(topic, callbacks);
        return () => callbacks.splice(callbacks.indexOf(callback), 1);
      },
    });
    try {
      if (route.length === 1) await openRunsTab(host);
      await flush();
      if (route.length === 4) assertRunDetailsHeader(host);
      assert.match(host.textContent, /running/i);
      if (route.length !== 4) assert.ok(host.querySelector('a[href="#automations/fill-from-sources/runs/run-7"]'));
      await SharedReact.act(() => {
        status = "completed";
        listeners.get("automation.run.finished")?.forEach((listener) => {
          listener({ runId: "run-7", status });
        });
      });
      await flush();
      assert.match(host.textContent, /completed/i);
    } finally {
      host.remove();
    }
  });
}
