import type { AutomationRule } from "../packages/contracts/automation/src/index.ts";
import { graphRow, type GraphRow } from "../packages/contracts/graph/src/index.ts";
import assert from "node:assert/strict";
import { installLocalization, localization, type Localization } from "../packages/contracts/i18n/src/index.ts";
import { test } from "node:test";
import {
  flush,
  makeContext,
  makeRule,
  mountAutomations,
  repliesInvoke,
  automationOps,
  type AutomationCall,
  clickButton,
  setInputValue,
  setSelectValue,
} from "./automations-workflow-harness.ts";
import type { UiComponentContext } from "../packages/contracts/ui/src/index.ts";
import { previewAutomationSchedule } from "../plugins/platform/automation-operations/src/rule-operations.ts";
import { SharedReact } from "./ui-platform-widgets.ts";
const wait = async (ms: number) => {
  await SharedReact.act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
};

const buttonsMatching = (host: HTMLElement, pattern: RegExp) =>
  [...host.querySelectorAll<HTMLButtonElement>("button")].filter((button) => pattern.test(button.textContent.trim()));

void test("list rows localize operations, show manual state, and filter rules by operation", async () => {
  const manual = makeRule({ manual: true }, "Manual workflow", "manual");
  const invoke = repliesInvoke({
    "automation.rule.list": { items: [manual, makeRule({ topic: "source.changed" })] },
    "automation.run.list": { items: [] },
  });
  const host = await mountAutomations(makeContext(["automations"], invoke));
  try {
    assert.doesNotMatch(host.textContent, /fill\.run/);
    assert.match(host.textContent, /Manual/);
    assert.match(host.textContent, /On event/);
    assert.match(host.textContent, /Never run/);
    assert.match(host.textContent, /Manual → (Run fill|Запуск заполнения)/);
    assert.match(host.textContent, /Run fill|Запуск заполнения/);
    assert.equal(host.querySelectorAll('[role="switch"]').length, 2);
    const search = host.querySelector<HTMLInputElement>('input[type="search"]');
    assert.ok(search);
    await setInputValue(search, "source.changed");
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
  assert.equal(order.at(-1), submit);
  assert.match(host.textContent, /Entities/);
  assert.doesNotMatch(host.textContent, /RAW_SPACE/);
  assert.equal(host.querySelector('input[type="text"]'), null);
}
async function assertSettingsForm(host: HTMLElement, calls: AutomationCall[]) {
  await flush();
  assert.match(host.textContent, /Workflow settings/);
  const trigger = host.querySelector<HTMLSelectElement>('select[aria-label="Trigger"]');
  assert.ok(trigger);
  await setSelectValue(trigger, "schedule");
  assert.match(host.textContent, /Europe\/Moscow/);
  await clickButton(host, /Weekdays|По будням/);
  await wait(300);
  await flush();
  const preview = calls.find((call) => call.op === previewAutomationSchedule.name);
  assert.deepEqual(preview?.input, { cron: "0 9 * * 1-5", timeZone: "Europe/Moscow", count: 5 });
  assert.match(host.textContent, /Next runs|Ближайшие запуски/);
  const submit = host.querySelector<HTMLFormElement>("form");
  assert.ok(submit);
  await clickButton(host, /^Save$|^Сохранить$/);
  const saved = calls.find((call) => call.op === automationOps.update.name);
  assert.deepEqual(saved?.input.trigger, {
    cron: "0 9 * * 1-5",
    timeZone: "Europe/Moscow",
  });
}
void test("typed workflow route splits the clean run form and workflow settings", async () => {
  const calls: AutomationCall[] = [];
  const invoke = repliesInvoke(
    {
      "workspace.current": { workspace: { timeZone: "Europe/Moscow" } },
      "connections.list": { items: [] },
      "automation.rule.list": { items: [makeRule({ manual: true })] },
      "automation.run.list": { items: [] },
      [previewAutomationSchedule.name]: { occurrences: ["2027-01-04T06:00:00.000Z"] },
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
function withAvailability(ctx: UiComponentContext): UiComponentContext {
  return {
    ...ctx,
    operations: ctx.operations.map((op) => {
      if (!op.dispatch) return op;
      return {
        ...op,
        dispatch: {
          ...op.dispatch,
          availability: {
            operation: "fill.plan",
            problemPath: ["blockedByAi"],
            readyPath: ["aiAvailable"],
            hint: "blocked",
            details: {
              operation: "ai.settings.policy.get",
              label: "ready",
              fields: [{ label: "model", path: ["model"] }],
            },
            action: { label: "configure", href: "#settings?section=ai-agent" },
          },
          locales: {
            en: { blocked: "Agent unavailable", ready: "Agent ready", model: "Model", configure: "Configure" },
          },
        },
      };
    }),
  };
}

for (const ready of [false, true]) {
  void test(`run availability handles agent readiness: ${String(ready)}`, async () => {
    const invoke = repliesInvoke({
      "connections.list": { items: [{ id: "git", displayName: "Git" }] },
      "automation.rule.list": { items: [makeRule({ manual: true })] },
      "automation.run.list": { items: [] },
      "fill.plan": { aiAvailable: ready },
      "ai.settings.policy.get": { model: "fixture-model" },
    });
    const ctx = withAvailability(makeContext(["automations", "fill-from-sources", "run"], invoke));
    const host = await mountAutomations(ctx);
    try {
      await flush();
      const button = host.querySelector<HTMLButtonElement>('form button[type="submit"]');
      assert.equal(button?.disabled, !ready);
      const notice = host.querySelector('[data-testid="dispatch-availability"]');
      assert.match(notice?.textContent ?? "", ready ? /Agent ready.*fixture-model/ : /Agent unavailable/);
    } finally {
      host.remove();
    }
  });
}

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
      (button) => button.textContent === "Select visible",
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
const localizedRule = (trigger: AutomationRule["trigger"] = { manual: true }) => ({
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
async function flushAsync(attempts = 8) {
  for (let index = 0; index < attempts; index += 1) await flush();
}
const ruleWithInput = (input: GraphRow) => ({
  ...makeRule({ manual: true }, "Fill from sources", "fill-from-sources"),
  input,
});
const runFixture = (): GraphRow => ({
  runId: "run-1",
  ruleId: "fill-from-sources",
  ruleRevision: "rev-1",
  name: "Fill from sources",
  status: "running",
  queuedAt: "2026-12-24T12:10:50Z",
  startedAt: "2026-12-24T12:10:51Z",
  audit: { actor: { id: "u-1", name: "Alice" }, via: "web" },
  trigger: { kind: "schedule", cron: "0 9 * * 1-5", timeZone: "Europe/Moscow", scheduledAt: "2026-12-24T06:00:00Z" },
});
const progressFixture = [
  { sequence: 0, at: "2026-12-24T12:10:52Z", kind: "progress", value: { phase: "executing" } },
  { sequence: 1, at: "2026-12-24T12:12:00Z", kind: "usage", value: { status: "complete", totalTokens: 42 } },
];
const fillNodes = () => [
  {
    id: "check-doc",
    title: "Check docs",
    kind: "document",
    unit: "records",
    pluginId: "adr",
    pluginName: "ADR",
    dependsOn: [],
    reason: "selected",
    status: "failed",
    error: "Missing owner",
    counters: { created: 1, updated: 0, deleted: 0, fresh: 0, skipped: 0, errors: 1, needsReview: 0 },
  },
];
const fillUsage = () => ({
  status: "complete",
  totalTokens: 42,
  budget: { maxTokens: 500 },
  byModel: [
    {
      providerId: "provider-a",
      modelId: "model-a",
      inputTokens: 10,
      outputTokens: 32,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      totalTokens: 42,
      status: "complete",
    },
  ],
});
const fillFixture = () => ({
  runId: "run-1",
  status: "partial",
  outcome: "unknown",
  commitSha: "abc123",
  nodesWritten: 12,
  edgesWritten: 3,
  skippedKinds: ["diagram"],
  counters: { created: 2, updated: 1, deleted: 0, fresh: 4, skipped: 0, errors: 1, needsReview: 1 },
  sources: [{ id: "s-1", kind: "git-repo", label: "repo · docs", revision: "rev-1" }],
  nodes: fillNodes(),
  problems: [{ producerId: "adr", path: "docs/adr.md", message: "Missing owner" }],
  producers: [
    {
      producerId: "adr",
      mode: "deterministic",
      coverage: "full",
      status: "partial",
      nodes: 12,
      edges: 3,
      skippedKinds: ["diagram"],
      problems: [{ producerId: "adr", path: "docs/adr.md", message: "Missing owner" }],
      error: "Owner missing",
    },
  ],
  usage: fillUsage(),
  startedAt: "2026-12-24T12:10:51Z",
  finishedAt: "2026-12-24T12:12:00Z",
});
function detailsInvoke(getRun: () => GraphRow, calls: AutomationCall[]): UiComponentContext["invoke"] {
  return (name, input) => {
    calls.push({ op: name, input: graphRow.parse(input ?? {}) });
    if (name === automationOps.rules.name) {
      const rule = ruleWithInput({
        source: { repository: "repo", path: "docs", kind: "git-repo", revision: "rev-1" },
        kinds: ["document", "task"],
      });
      return Promise.resolve({ items: [rule] });
    }
    if (name === automationOps.runs.name) return Promise.resolve({ items: [getRun()] });
    if (name === automationOps.getRun.name) return Promise.resolve({ run: getRun(), progress: progressFixture });
    if (name === automationOps.fillStatus.name) {
      const fill = fillFixture();
      return Promise.resolve({ running: true, runs: 1, lastRun: fill, report: fill });
    }
    if (name === automationOps.cancel.name) return Promise.resolve({ outcome: "committed", value: { id: "run-1" } });
    return Promise.resolve({ items: [] });
  };
}
void test("run rows and workflow history link to the run details screen", async () => {
  const run = {
    runId: "run-1",
    ruleId: "fill-from-sources",
    name: "Fill from sources",
    status: "completed",
    startedAt: "2026-12-21T11:18:00Z",
    finishedAt: "2026-12-21T11:19:00Z",
    summary: { records: 5, errors: 2 },
  };
  const invoke = repliesInvoke({
    "automation.rule.list": { items: [ruleWithInput({})] },
    "automation.run.list": { items: [run] },
  });
  const runs = await mountAutomations(makeContext(["automations"], invoke));
  try {
    const tab = runs.querySelectorAll<HTMLElement>('[role="tab"]')[1];
    assert.ok(tab);
    await SharedReact.act(() => {
      tab.click();
    });
    await flushAsync();
    assert.ok(runs.querySelector('a[href="#automations/fill-from-sources/runs/run-1"]'));
    assert.match(runs.textContent, /00:01:00/);
    assert.match(runs.textContent, /\+5 records/);
    assert.match(runs.textContent, /Errors: 2/);
    assert.match(runs.querySelector('[data-variant="code"]')?.textContent ?? "", /✓/);
  } finally {
    runs.remove();
  }
  const overview = await mountAutomations(makeContext(["automations", "fill-from-sources"], invoke));
  try {
    await flushAsync();
    assert.match(overview.textContent, /Run history|История запусков/);
    assert.ok(overview.querySelector('a[href="#automations/fill-from-sources/runs/run-1"]'));
  } finally {
    overview.remove();
  }
});
void test("typed run form opens the run details screen after starting", async () => {
  const calls: AutomationCall[] = [];
  const invoke = repliesInvoke(
    {
      "workspace.current": { workspace: { timeZone: "Europe/Moscow" } },
      "connections.list": { items: [{ id: "s-1", displayName: "Repo", supportsRevision: true }] },
      "automation.rule.list": { items: [ruleWithInput({ source: { id: "s-1", revision: "main" } })] },
      "automation.run.list": { items: [] },
      "automation.run.start": { outcome: "committed", value: { runId: "run-started", ruleId: "fill-from-sources" } },
    },
    calls,
  );
  const host = await mountAutomations(makeContext(["automations", "fill-from-sources", "run"], invoke));
  try {
    await flushAsync();
    const submit = host.querySelector<HTMLButtonElement>('button[type="submit"]');
    assert.ok(submit);
    assert.equal(submit.disabled, false);
    await SharedReact.act(() => {
      submit.click();
    });
    await flushAsync();
    assert.ok(calls.some((call) => call.op === automationOps.start.name));
    assert.equal(location.hash, "#automations/fill-from-sources/runs/run-started");
  } finally {
    host.remove();
    location.hash = "";
  }
});
function assertDetailsText(host: HTMLElement) {
  assert.match(host.textContent, /Подробности запуска|Run details/);
  assert.match(host.textContent, /Fill from sources/);
  assert.match(host.textContent, /Alice · Web/);
  assert.match(host.textContent, /On schedule/);
  assert.match(host.textContent, /repo · docs · git-repo · rev-1/);
  assert.match(host.textContent, /document, task/);
  assert.match(host.textContent, /rev-1/);
  assert.match(host.textContent, /Executing|Выполнение/);
  const tiles = [...host.querySelectorAll<HTMLElement>('[data-variant="tile"]')].map((tile) =>
    [...tile.querySelectorAll("h3, p")].map((item) => item.textContent.trim()).join("="),
  );
  assert.deepEqual(tiles, ["2=Created", "1=Updated", "0=Deleted", "0=Skipped", "1=Failed"]);
  assert.doesNotMatch(host.textContent, /undefined/);
  assert.match(host.textContent, /Check docs/);
  assert.match(host.textContent, /ADR/);
  assert.match(host.textContent, /provider-a/);
  assert.match(host.textContent, /model-a/);
  assert.match(host.textContent, /42/);
  assert.match(host.textContent, /Missing owner/);
  assert.match(host.textContent, /Owner missing/);
}
void test("run details renders status, source, progress and fill report", async () => {
  let currentRun = runFixture();
  const calls: AutomationCall[] = [];
  const invoke = detailsInvoke(() => currentRun, calls);
  const host = await mountAutomations(makeContext(["automations", "fill-from-sources", "runs", "run-1"], invoke));
  try {
    await flushAsync();
    assertDetailsText(host);
    assert.equal(buttonsMatching(host, /Refresh|Обновить/).length, 0);
    currentRun = {
      ...currentRun,
      status: "failed",
      error: "Automation progress was not persisted",
      finishedAt: "2026-12-24T12:12:00Z",
    };
    const stop = buttonsMatching(host, /^Stop$|^Остановить$/)[0];
    assert.ok(stop);
    await SharedReact.act(() => {
      stop.click();
    });
    await flushAsync();
    assert.ok(calls.some((call) => call.op === automationOps.cancel.name && call.input.id === "run-1"));
    assert.match(host.textContent, /Failed|Ошибка/);
    assert.match(host.textContent, /Automation progress was not persisted/);
    assert.match(host.textContent, /12\/24\/2026.*3:10:51 PM|24\.12\.2026.*15:10:51/);
    assert.equal(buttonsMatching(host, /^Stop$|^Остановить$/).length, 0);
    assert.equal(buttonsMatching(host, /^Run again$|^Запустить заново$/).length, 1);
  } finally {
    host.remove();
  }
});
void test("run details reports missing runs and unavailable operations", async () => {
  const invoke = repliesInvoke({
    "automation.rule.list": { items: [ruleWithInput({})] },
    "automation.run.list": { items: [] },
    "automation.run.get": { run: null },
  });
  const missing = await mountAutomations(makeContext(["automations", "fill-from-sources", "runs", "missing"], invoke));
  try {
    await flushAsync();
    assert.match(missing.textContent, /Run not found|Запуск не найден/);
  } finally {
    missing.remove();
  }
  const unavailable = await mountAutomations(
    makeContext(["automations", "fill-from-sources", "runs", "run-1"], invoke, [
      "automation.rule.list",
      "automation.run.list",
    ]),
  );
  try {
    await flushAsync();
    assert.match(unavailable.textContent, /unavailable|недоступны/);
  } finally {
    unavailable.remove();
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
    const listeners = new Map<string, ((payload: GraphRow) => void)[]>();
    const invoke: ReturnType<typeof repliesInvoke> = (name) => {
      if (name === automationOps.runs.name) return Promise.resolve({ items: [run()] });
      if (name === automationOps.getRun.name) return Promise.resolve({ run: run(), progress: [] });
      if (name === automationOps.rules.name) return Promise.resolve({ items: [makeRule({ manual: true })] });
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
