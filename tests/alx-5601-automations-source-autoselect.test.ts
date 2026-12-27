import assert from "node:assert/strict";
import { test } from "node:test";
import {
  clickButton,
  flush,
  makeContext,
  makeRule,
  mountAutomations,
  repliesInvoke,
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

void test("multiple connected sources keep source selection empty", async () => {
  const host = await mountAutomations(
    makeContext(
      ["automations", "fill-from-sources", "run"],
      sourceInvoke([
        { id: "madarch", displayName: "madarch" },
        { id: "other", displayName: "other" },
      ]),
    ),
  );
  try {
    await flushAsync();
    const select = host.querySelector<HTMLSelectElement>('select[aria-label="Choose a source"]');
    assert.ok(select);
    assert.equal(select.value, "");
    const submit = host.querySelector<HTMLButtonElement>('form button[type="submit"]');
    assert.ok(submit);
    assert.equal(submit.disabled, true);
  } finally {
    host.remove();
  }
});
