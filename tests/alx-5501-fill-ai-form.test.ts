import { fillWorkflow } from "../packages/contracts/automation/src/index.ts";
import type { GraphRow } from "../packages/contracts/graph/src/index.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildFillProvider } from "../plugins/platform/fill/src/operations.ts";
import { createFillService } from "../plugins/platform/fill/src/orchestrator.ts";
import { normalizeDispatchInput } from "../plugins/page/automations/src/dispatch.tsx";
import {
  flush,
  makeContext,
  makeRule,
  mountAutomations,
  repliesInvoke,
  automationOps,
  type AutomationCall,
  setInputValue,
} from "./automations-workflow-harness.ts";
import { SharedReact } from "./ui-platform-widgets.ts";

const provider = buildFillProvider({} as ReturnType<typeof createFillService>, undefined, true);
const fillRun = provider.operations.find((op) => op.name === fillWorkflow.operation);
assert.ok(fillRun?.dispatch);
const dispatch = fillRun.dispatch;

const fillPlan = { name: "fill.plan" };

const localized = (lang: "en" | "ru", key: string) => dispatch.locales[lang]?.[key];
const inputFor = (input: GraphRow) => ({
  ...makeRule({ manual: true }),
  input: { source: { id: "git" }, ...input },
});
const flushAsync = async (attempts = 8) => {
  for (let index = 0; index < attempts; index += 1) await flush();
};
const contextWith = (invoke: Parameters<typeof makeContext>[1]) => {
  const base = makeContext(["automations", "fill-from-sources", "run"], invoke);
  return {
    ...base,
    operations: base.operations.map((op) => (op.name === fillWorkflow.operation ? { ...op, dispatch } : op)),
  };
};
const responses = (ruleInput: GraphRow, extra: GraphRow = {}) => ({
  "automation.rule.list": { items: [inputFor(ruleInput)] },
  "automation.run.list": { items: [] },
  "connections.list": { items: [{ id: "git", displayName: "Git repo", connectorId: "source.git" }] },
  ...extra,
});
const chooseMode = async (mode: HTMLSelectElement, value: string) => {
  await SharedReact.act(async () => {
    mode.value = value;
    mode.dispatchEvent(new Event("change", { bubbles: true }));
    await Promise.resolve();
    await Promise.resolve();
  });
};
const ruleOptions = {
  "automation.run.start": { outcome: "committed", value: { runId: "run-1" } },
  "fill.plan": { blockedByAi: { nodeIds: ["agent:task:default"] } },
};

function assertBudgetFields() {
  for (const field of dispatch.fields.filter((entry) => entry.path[0] === "budget")) {
    assert.equal(field.type, "number");
    assert.deepEqual(field.when, { path: ["producers"], contains: "agent" });
    assert.equal(field.min, 1);
    assert.equal(field.max, undefined);
  }
}
function assertAvailability() {
  const availability = dispatch.availability;
  assert.ok(availability);
  assert.equal(availability.operation, "fill.plan");
  assert.deepEqual(availability.problemPath, ["blockedByAi"]);
  assert.deepEqual(availability.forward, [["producers"], ["kinds"], ["assignments"]]);
  assert.equal(availability.action?.href, "#settings?section=plugins");
}
function assertLocales() {
  for (const key of Object.keys(dispatch.locales.en ?? {})) {
    assert.ok(localized("ru", key), `missing ru translation for ${key}`);
  }
  assert.doesNotMatch(JSON.stringify(dispatch.locales), /24000|120000|maximum: 24|максимум: 24/i);
}
function assertNormalization() {
  assert.deepEqual(normalizeDispatchInput([], dispatch, { budget: { maxTurns: 4 } }), { producers: [] });
  assert.deepEqual(normalizeDispatchInput([], dispatch, { producers: ["agent"], budget: { maxTurns: 4 } }), {
    producers: ["agent"],
    budget: { maxTurns: 4 },
  });
}
void test("fill.run dispatch exposes producer mode, AI budget and closed availability probe", () => {
  assert.deepEqual(
    dispatch.fields.map((field) => [field.path.join("."), field.type]),
    [
      ["source.revision", "string"],
      ["producers", "choice-list"],
      ["kinds", "entity-kinds"],
      ["budget.maxTurns", "number"],
      ["budget.maxTokens", "number"],
      ["budget.timeoutMs", "number"],
    ],
  );
  const producers = dispatch.fields.find((field) => field.path[0] === "producers");
  assert.ok(producers?.type === "choice-list");
  assert.deepEqual(producers.defaultValue, []);
  assert.deepEqual(
    producers.options.map((option) => option.value),
    ["", "agent"],
  );
  assertBudgetFields();
  assertAvailability();
  assertLocales();
  assertNormalization();
});

async function initialMode(host: HTMLElement): Promise<HTMLSelectElement> {
  await flushAsync();
  const mode = [...host.querySelectorAll<HTMLSelectElement>("select")].find((select) =>
    [...select.options].some((option) => option.value === "agent"),
  );
  assert.ok(mode);
  assert.equal(mode.value, "");
  assert.equal(host.querySelectorAll('input[type="number"]').length, 0);
  assert.equal(host.querySelector('[data-testid="dispatch-availability"]'), null);
  return mode;
}
function assertAiModeShown(host: HTMLElement, calls: AutomationCall[]): HTMLInputElement[] {
  const probe = calls.find((call) => call.op === fillPlan.name);
  assert.deepEqual(probe?.input, { producers: ["agent"] });
  const numbers = [...host.querySelectorAll<HTMLInputElement>('input[type="number"]')];
  assert.equal(numbers.length, 3);
  const alert = host.querySelector('[role="alert"]');
  assert.ok(alert);
  assert.match(alert.textContent, /AI profile is configured|AI-профиль не настроен/);
  assert.match(alert.textContent, /MADARCH_AI_PROFILES/);
  assert.doesNotMatch(host.textContent, /ai-unavailable-hint/);
  const link = host.querySelector<HTMLAnchorElement>('a[href="#settings?section=plugins"]');
  assert.ok(link);
  assert.match(link.textContent, /Open settings|Открыть настройки/);
  return numbers;
}
async function assertBudgetValidation(host: HTMLElement, first: HTMLInputElement) {
  await setInputValue(first, "0");
  await flushAsync();
  assert.match(host.textContent, /must be a positive whole number|должно быть целым положительным/);
  assert.equal(host.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled, true);
  await setInputValue(first, "4");
  await flushAsync();
  assert.doesNotMatch(host.textContent, /must be a positive whole number|должно быть целым положительным/);
}
async function submitRun(host: HTMLElement) {
  const submit = host.querySelector<HTMLButtonElement>('button[type="submit"]');
  assert.ok(submit && !submit.disabled);
  await SharedReact.act(async () => {
    submit.click();
    await Promise.resolve();
    await Promise.resolve();
  });
}
void test("AI mode shows honest unconfigured hint, budget fields and validates positive numbers", async () => {
  const calls: AutomationCall[] = [];
  const invoke = repliesInvoke(responses({}, ruleOptions), calls);
  const host = await mountAutomations(contextWith(invoke));
  try {
    const mode = await initialMode(host);
    await chooseMode(mode, "agent");
    await flushAsync();
    const numbers = assertAiModeShown(host, calls);
    const first = numbers.at(0);
    assert.ok(first);
    await assertBudgetValidation(host, first);
    await submitRun(host);
    assert.deepEqual(calls.find((call) => call.op === automationOps.start.name)?.input, {
      id: "fill-from-sources",
      revision: "r1",
      input: { source: { id: "git" }, producers: ["agent"], budget: { maxTurns: 4 } },
    });
    await chooseMode(mode, "");
    await flushAsync();
    assert.equal(host.querySelectorAll('input[type="number"]').length, 0);
    assert.equal(host.querySelector('[data-testid="dispatch-availability"]'), null);
    await submitRun(host);
    const starts = calls.filter((call) => call.op === automationOps.start.name);
    assert.equal(starts.length, 2);
    assert.deepEqual(starts.at(-1)?.input, {
      id: "fill-from-sources",
      revision: "r1",
      input: { source: { id: "git" }, producers: [] },
    });
  } finally {
    host.remove();
  }
});

void test("AI mode hides the unconfigured hint when fill.plan reports no blocker", async () => {
  const invoke = repliesInvoke(responses({ producers: ["agent"] }, { "fill.plan": { nodes: [] } }));
  const host = await mountAutomations(contextWith(invoke));
  try {
    await flushAsync();
    assert.equal(host.querySelectorAll('input[type="number"]').length, 3);
    assert.equal(host.querySelector('[data-testid="dispatch-availability"]'), null);
  } finally {
    host.remove();
  }
});
