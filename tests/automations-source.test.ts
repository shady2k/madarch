import assert from "node:assert/strict";
import { test } from "node:test";
import {
  flush,
  makeContext,
  makeRule,
  mountAutomations,
  repliesInvoke,
  setSelectValue,
} from "./automations-workflow-harness.ts";

const sources = [
  { id: "git", displayName: "Git repo", connectorId: "source.git", supportsRevision: true },
  { id: "tree", displayName: "Worktree", connectorId: "source.worktree" },
];
const invoke = repliesInvoke({
  "workspace.current": { workspace: { timeZone: "Europe/Moscow" } },
  "connections.list": { items: sources },
  "automation.rule.list": { items: [makeRule({ manual: true })] },
  "automation.run.list": { items: [] },
});
void test("source picker shows plugin-specific fields only for the selected source", async () => {
  const host = await mountAutomations(makeContext(["automations", "fill-from-sources", "run"], invoke));
  try {
    await flush();
    const picker = host.querySelector<HTMLSelectElement>('select[aria-label="Choose a source"]');
    assert.ok(picker);
    await setSelectValue(picker, "tree");
    assert.equal(host.querySelectorAll('input[type="text"]').length, 0);
    await setSelectValue(picker, "git");
    assert.equal(host.querySelectorAll('input[type="text"]').length, 1);
    assert.match(host.textContent, /Git revision|Ревизия Git/);
  } finally {
    host.remove();
  }
});

void test("a removed configured source is replaced by the only connected source", async () => {
  const invoke = repliesInvoke({
    "automation.rule.list": {
      items: [{ ...makeRule({ manual: true }), input: { source: { id: "removed", revision: "old-branch" } } }],
    },
    "automation.run.list": { items: [] },
    "connections.list": {
      items: [{ id: "madarch", displayName: "madarch", supportsRevision: true }],
    },
  });
  const host = await mountAutomations(makeContext(["automations", "fill-from-sources", "run"], invoke));
  try {
    await flush();
    await flush();
    assert.equal(host.querySelector<HTMLSelectElement>('select[aria-label="Choose a source"]')?.value, "madarch");
    assert.equal(host.querySelector<HTMLInputElement>('form input[type="text"]')?.value, "");
    assert.equal(host.querySelector<HTMLButtonElement>('form button[type="submit"]')?.disabled, false);
  } finally {
    host.remove();
  }
});
