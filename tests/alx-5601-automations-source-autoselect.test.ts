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

const flushAsync = async (attempts = 6) => {
  for (let index = 0; index < attempts; index += 1) await flush();
};

const sourceInvoke = (
  items: readonly { id: string; displayName: string; connectorId?: string }[],
  calls: { op: string; input: unknown }[] = [],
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
}

async function assertManualClearAndSubmit(
  host: HTMLElement,
  select: HTMLSelectElement,
  submit: HTMLButtonElement,
  calls: { op: string; input: unknown }[],
) {
  await setSelectValue(select, "");
  await flushAsync();
  assert.equal(select.value, "");
  assert.equal(submit.disabled, true);
  await setSelectValue(select, "madarch");
  await flushAsync();
  await clickButton(host, /^Start$|^Run$/);
  const started = calls.find((call) => call.op === "automation.run.start");
  assert.deepEqual((started?.input as { input?: unknown } | undefined)?.input, {
    source: { id: "madarch" },
  });
}

void test("single connected source is auto-selected and run submit action sits at the bottom of the form", async () => {
  const calls: { op: string; input: unknown }[] = [];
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
  const calls: { op: string; input: unknown }[] = [];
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
    const updated = calls.find((call) => call.op === "automation.rule.update");
    assert.ok(updated, "automation.rule.update must be called");
    const savedInput = (updated.input as { input?: { source?: { id?: string } } } | undefined)?.input;
    assert.equal(savedInput?.source?.id, undefined);
  } finally {
    host.remove();
  }
});

void test("multiple connected sources default to all sources and submit one run per source", async () => {
  const calls: { op: string; input: unknown }[] = [];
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
    const select = host.querySelector<HTMLSelectElement>('select[aria-label="Choose a source"]');
    assert.ok(select);
    assert.equal(select.value, "");
    const selectedOption = select.selectedOptions.item(0);
    assert.ok(selectedOption);
    assert.match(selectedOption.textContent, /^(All sources|Все источники)$/);
    assertActionsAtBottom(host);
    const submit = host.querySelector<HTMLButtonElement>('form button[type="submit"]');
    assert.ok(submit);
    assert.equal(submit.disabled, false);
    await clickButton(host, /^Start$|^Run$/);
    await flushAsync();
    const started = calls.filter((call) => call.op === "automation.run.start");
    assert.deepEqual(
      started.map((call) => (call.input as { input?: unknown } | undefined)?.input),
      [{ source: { id: "madarch" } }, { source: { id: "other" } }],
    );
  } finally {
    host.remove();
  }
});

void test("partial failure on all sources shows queued vs pending and retry does not re-queue confirmed source", async () => {
  const startedIds: string[] = [];
  let failB = true;
  const baseInvoke = sourceInvoke([
    { id: "source-a", displayName: "Source A" },
    { id: "source-b", displayName: "Source B" },
  ]);
  const invoke = async (op: string, input: unknown, signal: AbortSignal) => {
    if (op === "automation.run.start") {
      const sourceId = (input as { input?: { source?: { id?: string } } } | undefined)?.input?.source?.id ?? "";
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
    const alertText = host.textContent;
    assert.match(alertText, /Queued: Source A|Поставлены в очередь: Source A/);
    assert.match(alertText, /Not queued: Source B|Не поставлены: Source B/);
    failB = false;
    await clickButton(host, /^Start$|^Run$/);
    await flushAsync();
    assert.deepEqual(startedIds, ["source-a", "source-b", "source-b"]);
  } finally {
    host.remove();
  }
});
