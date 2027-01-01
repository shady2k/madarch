import { graphRow, type GraphRow } from "../packages/contracts/graph/src/index.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  clickButton,
  flush,
  makeContext,
  makeRule,
  mountAutomations,
  repliesInvoke,
  automationOps,
  type AutomationCall,
  setInputValue,
  setSelectValue,
} from "./automations-workflow-harness.ts";
import { subscribeToToasts, type UiToast, type UiComponentContext } from "../packages/contracts/ui/src/index.ts";

const flushAsync = async (attempts = 6) => {
  for (let index = 0; index < attempts; index += 1) await flush();
};

const sourceInvoke = (
  items: readonly { id: string; displayName: string; connectorId?: string }[],
  calls: AutomationCall[] = [],
) =>
  repliesInvoke(
    {
      "automation.rule.list": { items: [makeRule({ manual: true })] },
      "automation.run.list": { items: [] },
      "connections.list": { items },
      "automation.run.start": { outcome: "committed", value: { runId: "run-1" } },
    },
    calls,
  );

function assertActionsAtBottom(host: HTMLElement) {
  const layout = host.querySelector<HTMLElement>(".ui-form-layout");
  assert.ok(layout);
  const last = [...layout.children].at(-1);
  assert.ok(last?.classList.contains("ui-form-actions"), "form actions must be the last element in ui-form-layout");
  assert.ok(last?.classList.contains("fixed") && last.classList.contains("bottom-0"), "run actions must pin to bottom");
}

async function assertManualClearAndSubmit(
  host: HTMLElement,
  select: HTMLSelectElement,
  submit: HTMLButtonElement,
  calls: AutomationCall[],
) {
  await setSelectValue(select, "");
  await flushAsync();
  assert.equal(select.value, "");
  assert.equal(submit.disabled, true);
  await setSelectValue(select, "madarch");
  await flushAsync();
  await clickButton(host, /^Start$|^Run$/);
  const started = calls.find((call) => call.op === automationOps.start.name);
  assert.deepEqual(started?.input.input, {
    source: { id: "madarch" },
  });
}

void test("empty connected sources state shows explicit message, connect button, and disabled submit", async () => {
  const host = await mountAutomations(makeContext(["automations", "fill-from-sources", "run"], sourceInvoke([])));
  try {
    await flushAsync();
    assert.match(host.textContent, /No connected sources|Нет подключённых источников/);
    assert.match(host.textContent, /Connect source|Подключить источник/);
    const submit = host.querySelector<HTMLButtonElement>('form button[type="submit"]');
    assert.ok(submit);
    assert.equal(submit.disabled, true);
    assertActionsAtBottom(host);
  } finally {
    host.remove();
  }
});

void test("single connected source is auto-selected and run submit action sits at the bottom of the form", async () => {
  const calls: AutomationCall[] = [];
  const host = await mountAutomations(
    makeContext(
      ["automations", "fill-from-sources", "run"],
      sourceInvoke([{ id: "madarch", displayName: "madarch", connectorId: "source.worktree" }], calls),
    ),
  );
  try {
    await flushAsync();
    const select = host.querySelector<HTMLSelectElement>('select[aria-label="Choose a source"]');
    assert.ok(select);
    assert.equal(select.value, "madarch");
    assertActionsAtBottom(host);
    const submit = host.querySelector<HTMLButtonElement>('form button[type="submit"]');
    assert.ok(submit);
    assert.equal(submit.disabled, false);
    await assertManualClearAndSubmit(host, select, submit, calls);
  } finally {
    host.remove();
  }
});

void test("settings mode does not auto-select the single source when saving schedule changes", async () => {
  const calls: AutomationCall[] = [];
  const invoke = repliesInvoke(
    {
      "workspace.current": { workspace: { timeZone: "Europe/Moscow" } },
      "automation.rule.list": { items: [makeRule({ cron: "0 9 * * *" })] },
      "automation.run.list": { items: [] },
      "connections.list": { items: [{ id: "madarch", displayName: "madarch", connectorId: "source.worktree" }] },
      "automation.rule.update": { outcome: "committed" },
    },
    calls,
  );
  const host = await mountAutomations(makeContext(["automations", "fill-from-sources", "settings"], invoke));
  try {
    await flushAsync();
    const select = host.querySelector<HTMLSelectElement>('select[aria-label="Choose a source"]');
    assert.ok(select);
    assert.equal(select.value, "");
    const cron = [...host.querySelectorAll<HTMLInputElement>("input")].find((el) => el.value === "0 9 * * *");
    assert.ok(cron);
    await setInputValue(cron, "0 10 * * *");
    await flushAsync();
    await clickButton(host, /^Save$/);
    await flushAsync();
    const updated = calls.find((call) => call.op === automationOps.update.name);
    assert.ok(updated, "automation.rule.update must be called");
    const savedInput = graphRow.parse(updated.input.input);
    assert.equal(graphRow.parse(savedInput.source ?? {}).id, undefined);
  } finally {
    host.remove();
  }
});

function assertAllSourcesSelected(host: HTMLElement) {
  const select = host.querySelector<HTMLSelectElement>('select[aria-label="Choose a source"]');
  assert.ok(select);
  assert.equal(select.value, "");
  const selectedOption = select.selectedOptions.item(0);
  assert.ok(selectedOption);
  assert.match(selectedOption.textContent, /^(All sources|Все источники)$/);
  assert.match(
    host.textContent,
    /Runs for every connected source\.|Запуск выполнится для всех подключённых источников\./,
  );
}

void test("multiple connected sources default to all sources and submit one run per source", async () => {
  const calls: AutomationCall[] = [];
  const host = await mountAutomations(
    makeContext(
      ["automations", "fill-from-sources", "run"],
      sourceInvoke(
        [
          { id: "madarch", displayName: "madarch" },
          { id: "other", displayName: "other" },
        ],
        calls,
      ),
    ),
  );
  try {
    await flushAsync();
    assertAllSourcesSelected(host);
    assertActionsAtBottom(host);
    const submit = host.querySelector<HTMLButtonElement>('form button[type="submit"]');
    assert.ok(submit);
    assert.equal(submit.disabled, false);
    await clickButton(host, /^Start$|^Run$/);
    await flushAsync();
    const started = calls.filter((call) => call.op === automationOps.start.name);
    assert.deepEqual(
      started.map((call) => call.input.input),
      [{ source: { id: "madarch" } }, { source: { id: "other" } }],
    );
  } finally {
    host.remove();
  }
});

function captureToasts() {
  const toasts: UiToast[] = [];
  const unsubscribe = subscribeToToasts((toast) => {
    toasts.push(toast);
  });
  return { toasts, unsubscribe };
}

function runSourceId(request: GraphRow): string {
  const payload = graphRow.parse(request.input);
  const id = graphRow.parse(payload.source ?? {}).id;
  return typeof id === "string" ? id : "";
}

void test("partial failure on all sources shows queued vs pending toast and retry does not re-queue confirmed source", async () => {
  const startedIds: string[] = [];
  const { toasts, unsubscribe } = captureToasts();
  let failB = true;
  const baseInvoke = sourceInvoke([
    { id: "source-a", displayName: "Source A" },
    { id: "source-b", displayName: "Source B" },
  ]);
  const invoke: UiComponentContext["invoke"] = async (op, input, signal) => {
    if (op === automationOps.start.name) {
      const sourceId = runSourceId(graphRow.parse(input));
      startedIds.push(sourceId);
      if (sourceId === "source-b" && failB) throw new Error("source B unavailable");
      return { outcome: "committed", value: { runId: `run-${String(startedIds.length)}` } };
    }
    return baseInvoke(op, input, signal);
  };
  const host = await mountAutomations(makeContext(["automations", "fill-from-sources", "run"], invoke));
  try {
    await flushAsync();
    await clickButton(host, /^Start$|^Run$/);
    await flushAsync();
    assert.deepEqual(startedIds, ["source-a", "source-b"]);
    assert.equal(host.querySelectorAll('[role="alert"]').length, 0, "partial failure must not render inline alert");
    assert.equal(toasts.length, 1, "partial failure must emit a single toast notification");
    assert.equal(toasts[0]?.variant, "alert");
    const alertText = toasts[0].message;
    assert.doesNotMatch(alertText, /source B unavailable|Request failed/);
    assert.match(alertText, /Queued: Source A|Поставлены в очередь: Source A/);
    assert.match(alertText, /Not sent: Source B|Не отправлены: Source B/);
    assert.match(alertText, /retry only the remaining sources|отправит только оставшиеся источники/);
    failB = false;
    await clickButton(host, /^Start$|^Run$/);
    await flushAsync();
    assert.deepEqual(startedIds, ["source-a", "source-b", "source-b"]);
  } finally {
    unsubscribe();
    host.remove();
  }
});

void test("full failure on all sources shows one localized toast without raw error", async () => {
  const { toasts, unsubscribe } = captureToasts();
  const baseInvoke = sourceInvoke([
    { id: "source-a", displayName: "Source A" },
    { id: "source-b", displayName: "Source B" },
  ]);
  const invoke: UiComponentContext["invoke"] = async (op, input, signal) => {
    if (op === automationOps.start.name) throw new Error("Request failed (500).");
    return baseInvoke(op, input, signal);
  };
  const host = await mountAutomations(makeContext(["automations", "fill-from-sources", "run"], invoke));
  try {
    await flushAsync();
    await clickButton(host, /^Start$|^Run$/);
    await flushAsync();
    assert.equal(host.querySelectorAll('[role="alert"]').length, 0, "full batch failure must not render inline alert");
    assert.equal(toasts.length, 1, "full batch failure must emit a single localized toast");
    assert.equal(toasts[0]?.variant, "alert");
    const alertText = toasts[0].message;
    assert.doesNotMatch(alertText, /Request failed \(500\)/);
    assert.match(alertText, /Could not queue: Source A, Source B|Не удалось отправить в очередь: Source A, Source B/);
  } finally {
    unsubscribe();
    host.remove();
  }
});

void test("full failure on single source shows localized error instead of raw request message", async () => {
  const baseInvoke = sourceInvoke([{ id: "madarch", displayName: "madarch", connectorId: "source.worktree" }]);
  const invoke: UiComponentContext["invoke"] = async (op, input, signal) => {
    if (op === automationOps.start.name) throw new Error("Request failed (500).");
    return baseInvoke(op, input, signal);
  };
  const host = await mountAutomations(makeContext(["automations", "fill-from-sources", "run"], invoke));
  try {
    await flushAsync();
    await clickButton(host, /^Start$|^Run$/);
    await flushAsync();
    const alerts = [...host.querySelectorAll('[role="alert"]')];
    assert.equal(alerts.length, 1);
    const alertText = alerts[0]?.textContent ?? "";
    assert.doesNotMatch(alertText, /Request failed \(500\)/);
    assert.match(alertText, /Could not start the workflow\.|Не удалось запустить процесс\./);
  } finally {
    host.remove();
  }
});
