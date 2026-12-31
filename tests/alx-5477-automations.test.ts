import PageLoading from "../plugins/ui/page-loading/src/browser.tsx";
import "./dom.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { AutomationRule, AutomationRun, AutomationStore } from "../packages/contracts/automation/src/index.ts";
import type { Queue, Delivery } from "../packages/contracts/queue/src/index.ts";
import type { RuleAuthority, ScopedOperations } from "../packages/contracts/operations/src/index.ts";
import { parseInput } from "../plugins/platform/operations/src/access.ts";
import { buildFillProvider } from "../plugins/platform/fill/src/operations.ts";
import { createFillService } from "../plugins/platform/fill/src/orchestrator.ts";
import type { UiComponentContext } from "../packages/contracts/ui/src/index.ts";
import { PRODUCT_MANAGEMENT_PRESET } from "../plugins/preset/product-management/src/index.ts";
import { mountReactComponent } from "../plugins/interface/web/src/react-mount.tsx";
import { createComponentLookup } from "../plugins/interface/web/src/react-registry.tsx";
import Alert from "../plugins/ui/alert/src/browser.tsx";
import AutomationWorkspace from "../plugins/ui/automation-workspace/src/browser.tsx";
import ConfirmationPanel from "../plugins/ui/confirmation-panel/src/browser.tsx";
import Badge from "../plugins/ui/badge/src/browser.tsx";
import Button from "../plugins/ui/button/src/browser.tsx";
import Card from "../plugins/ui/card/src/browser.tsx";
import CollectionView from "../plugins/ui/collection-view/src/browser.tsx";
import FilterBar from "../plugins/ui/filter-bar/src/browser.tsx";
import Input from "../plugins/ui/input/src/browser.tsx";
import Header from "../plugins/ui/page-header/src/browser.tsx";
import Table from "../plugins/ui/table/src/browser.tsx";
import Tabs from "../plugins/ui/tabs/src/browser.tsx";
import Automations from "../plugins/page/automations/src/browser.tsx";
import { startWorker } from "../plugins/platform/automation/src/worker.ts";
import { RUN } from "../plugins/platform/automation/src/triggers.ts";
import { failureOutcome, failureStatus, statusOf } from "../apps/madarch/src/automation-trigger.ts";
import { buildRunAuthority, invokeRule } from "../apps/madarch/src/automation.ts";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const COMPONENTS = {
  "ui.alert": Alert,
  "ui.automation-workspace": AutomationWorkspace,
  "ui.confirmation-panel": ConfirmationPanel,
  "ui.badge": Badge,
  "ui.button": Button,
  "ui.card": Card,
  "ui.collection-view": CollectionView,
  "ui.filter-bar": FilterBar,
  "ui.input": Input,
  "ui.page-header": Header,
  "ui.page-loading": PageLoading,
  "ui.table": Table,
  "ui.tabs": Tabs,
};

const DISPATCH_SCHEMA = {
  fields: [{ path: ["source", "id"] as const, label: "source", type: "string" as const, required: true }],
  locales: { en: { source: "Source" }, ru: { source: "Источник" } },
};

function makeContext(overrides?: Partial<UiComponentContext>): UiComponentContext {
  const component = createComponentLookup(
    new Map(Object.entries(COMPONENTS).map(([id, render]) => [id, { render, framework: "react" as const }])),
  );
  return {
    component,
    operations: [
      { name: "automation.rule.list", owner: "automation-operations", description: "List rules" },
      { name: "automation.run.list", owner: "automation-operations", description: "List runs" },
      { name: "automation.run.start", owner: "automation-operations", description: "Start run" },
      { name: "automation.run.cancel", owner: "automation-operations", description: "Cancel run" },
      { name: "fill.run", owner: "fill", description: "Run fill", dispatch: DISPATCH_SCHEMA },
    ],
    props: { automations: PRODUCT_MANAGEMENT_PRESET.views.automations },
    componentId: "page.automations",
    instanceId: "automations-main",
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
    route: ["automations"],
    signal: new AbortController().signal,
    invoke: () => Promise.resolve({ items: [] }),
    ...overrides,
  };
}

void test("Run button navigates to #automations/<id>/run for rules with dispatch schema", async () => {
  const calls: string[] = [];
  const rule = {
    ruleId: "fill-rule",
    revision: "rev-1",
    name: "Fill from sources",
    enabled: true,
    trigger: { manual: true },
    operation: "fill.run",
  };
  const ctx = makeContext({
    invoke: (name) => {
      calls.push(name);
      return Promise.resolve({ items: name === "automation.rule.list" ? [rule] : [] });
    },
  });
  const root = document.createElement("main");
  document.body.append(root);
  location.hash = "#automations";
  try {
    await SharedReact.act(async () => {
      root.append(mountReactComponent(Automations, ctx));
      await Promise.resolve();
    });
    const runBtn = [...root.querySelectorAll("button")].find((b) => /Run|Запустить/.test(b.textContent));
    assert.ok(runBtn);
    await SharedReact.act(async () => {
      runBtn.click();
      await Promise.resolve();
    });
    assert.equal(location.hash, "#automations/fill-rule/run");
    assert.equal(calls.includes("automation.run.start"), false);
  } finally {
    root.remove();
    location.hash = "";
  }
});

function cancel422Context(calls: string[]) {
  let runStatus = "queued";
  return makeContext({
    invoke: (name) => {
      calls.push(name);
      if (name === "automation.run.list") {
        return Promise.resolve({
          items: [
            {
              ruleId: "r-1",
              runId: "run-1",
              name: "Fill from sources",
              status: runStatus,
              startedAt: "2026-12-24T19:08:55Z",
            },
          ],
        });
      }
      if (name === "automation.run.cancel") {
        runStatus = "failed";
        return Promise.reject(Object.assign(new Error("Request failed (422)."), { status: 422 }));
      }
      return Promise.resolve({ items: [] });
    },
  });
}

void test("Cancel run refreshes list and shows localized message on 422", async () => {
  const calls: string[] = [];
  const root = document.createElement("main");
  document.body.append(root);
  try {
    await SharedReact.act(async () => {
      root.append(mountReactComponent(Automations, cancel422Context(calls)));
      await Promise.resolve();
    });
    const runsTab = root.querySelectorAll<HTMLElement>('[role="tab"]')[1];
    assert.ok(runsTab);
    await SharedReact.act(async () => {
      runsTab.click();
      await Promise.resolve();
    });
    const cancelBtn = [...root.querySelectorAll("button")].find((b) =>
      /Cancel run|Отменить запуск/.test(b.textContent),
    );
    assert.ok(cancelBtn);
    const listCallsBefore = calls.filter((c) => c === "automation.run.list").length;
    await SharedReact.act(async () => {
      cancelBtn.click();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    const toast = root.querySelector('[data-testid="automation-toast"]');
    assert.ok(toast);
    assert.match(toast.textContent, /Run has already finished|Запуск уже завершился/);
    assert.doesNotMatch(toast.textContent, /Request failed \(422\)/);
    assert.ok(calls.filter((c) => c === "automation.run.list").length > listCallsBefore);
    assert.match(root.textContent, /Failed|Ошибка/);
  } finally {
    root.remove();
  }
});

function activeCancel422Context() {
  return makeContext({
    invoke: (name) => {
      if (name === "automation.run.list") {
        return Promise.resolve({
          items: [
            {
              ruleId: "r-1",
              runId: "run-active",
              name: "Fill from sources",
              status: "running",
              startedAt: "2026-12-24T19:08:55Z",
            },
          ],
        });
      }
      if (name === "automation.run.cancel") {
        return Promise.reject(Object.assign(new Error("Request failed (422)."), { status: 422 }));
      }
      return Promise.resolve({ items: [] });
    },
  });
}

void test("Cancel run does not claim finished when refreshed run is still active", async () => {
  const root = document.createElement("main");
  document.body.append(root);
  try {
    await SharedReact.act(async () => {
      root.append(mountReactComponent(Automations, activeCancel422Context()));
      await Promise.resolve();
    });
    const runsTab = root.querySelectorAll<HTMLElement>('[role="tab"]')[1];
    assert.ok(runsTab);
    await SharedReact.act(async () => {
      runsTab.click();
      await Promise.resolve();
    });
    const cancelBtn = [...root.querySelectorAll("button")].find((b) =>
      /Cancel run|Отменить запуск/.test(b.textContent),
    );
    assert.ok(cancelBtn);
    await SharedReact.act(async () => {
      cancelBtn.click();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    const toast = root.querySelector('[data-testid="automation-toast"]');
    assert.ok(toast);
    assert.match(toast.textContent, /still active|всё ещё выполняется/);
    assert.doesNotMatch(toast.textContent, /already finished|уже завершился/);
    assert.doesNotMatch(toast.textContent, /Request failed \(422\)/);
  } finally {
    root.remove();
  }
});

function cancel422RefreshErrorContext() {
  let failRunList = false;
  const rule = {
    ruleId: "r-1",
    revision: "rev-1",
    name: "Fill from sources",
    enabled: true,
    trigger: { manual: true },
    operation: "fill.run",
  };
  const run = {
    ruleId: "r-1",
    runId: "run-refresh-fail",
    name: "Fill from sources",
    status: "queued",
    startedAt: "2026-12-24T19:08:55Z",
  };
  return makeContext({
    route: ["automations", "r-1"],
    invoke: (name) => {
      if (name === "automation.rule.list") return Promise.resolve({ items: [rule] });
      if (name === "automation.run.list")
        return failRunList ? Promise.reject(new Error("Temporary read failure")) : Promise.resolve({ items: [run] });
      if (name === "automation.run.cancel") {
        failRunList = true;
        return Promise.reject(Object.assign(new Error("Request failed (422)."), { status: 422 }));
      }
      return Promise.resolve({ items: [] });
    },
  });
}

void test("Cancel run keeps history and shows cancel error when refresh fails after 422", async () => {
  const root = document.createElement("main");
  document.body.append(root);
  try {
    await SharedReact.act(async () => {
      root.append(mountReactComponent(Automations, cancel422RefreshErrorContext()));
      await Promise.resolve();
    });
    const cancelBtn = [...root.querySelectorAll("button")].find((b) =>
      /Cancel run|Отменить запуск/.test(b.textContent),
    );
    assert.ok(cancelBtn);
    await SharedReact.act(async () => {
      cancelBtn.click();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    const alert = root.querySelector('[role="alert"]');
    assert.ok(alert);
    assert.match(alert.textContent, /Could not cancel|Не удалось отменить запуск/);
    assert.doesNotMatch(alert.textContent, /Request failed \(422\)/);
    assert.match(root.textContent, /Fill from sources/);
    assert.doesNotMatch(root.textContent, /Could not load|Не удалось загрузить/);
  } finally {
    root.remove();
  }
});

function realFillScoped(): ScopedOperations {
  const provider = buildFillProvider({} as ReturnType<typeof createFillService>, undefined, true);
  const fillRun = provider.operations.find((op) => op.name === "fill.run");
  assert.ok(fillRun?.validate);
  const validate = fillRun.validate.bind(fillRun);
  return {
    invoke: (_auth, _perms, _op, input, signal) =>
      parseInput(
        (raw) => {
          validate(raw);
          return raw;
        },
        input,
        signal,
        () => {},
      ),
  } as ScopedOperations;
}

void test("real fill.run validation failure with empty or revision-only input records missing source reason", async () => {
  const scoped = realFillScoped();
  const emptyResult = await invokeRule(
    scoped,
    {} as RuleAuthority,
    { ...WORKER_RULE, input: {} },
    new AbortController().signal,
    () => Promise.resolve(),
    { connected: true, sourceRootConfigured: false },
  );
  assert.deepEqual(emptyResult, { status: "failed", error: "Invalid input: missing source" });
  const revisionOnly = await invokeRule(
    scoped,
    {} as RuleAuthority,
    { ...WORKER_RULE, input: { source: { revision: "main" } } },
    new AbortController().signal,
    () => Promise.resolve(),
    { connected: true, sourceRootConfigured: false },
  );
  assert.deepEqual(revisionOnly, { status: "failed", error: "Invalid input: missing source" });
  assert.deepEqual(
    failureOutcome(new Error("Invalid input"), false, false, {
      operation: "fill.run",
      input: { source: { revision: "main" }, mode: "invalid" },
      fillSource: { connected: true, sourceRootConfigured: true },
    }),
    { status: "failed", error: "Invalid input" },
  );
  assert.deepEqual(
    failureOutcome(new Error("Invalid input"), false, false, {
      operation: "fill.run",
      input: { source: { id: "conn-1" }, mode: "invalid" },
      fillSource: { connected: true, sourceRootConfigured: false },
    }),
    { status: "failed", error: "Invalid input" },
  );
});

void test("invokeRule preserves completed outcome when usage progress write fails", async () => {
  const scoped = {
    invoke: () =>
      Promise.resolve({
        outcome: "committed",
        value: { status: "completed", usage: { inputTokens: 10, outputTokens: 5 } },
      }),
  } as unknown as ScopedOperations;
  const result = await invokeRule(
    scoped,
    {} as RuleAuthority,
    { ...WORKER_RULE, input: { source: { id: "conn-1" } } },
    new AbortController().signal,
    () => Promise.reject(new Error("PG write failed")),
  );
  assert.equal(result, "completed");
});

void test("fill summary counts problem entries, not the length of malformed fields", async () => {
  const authority = buildRunAuthority(WORKER_RULE, WORKER_RUN, []);
  for (const [problems, errors] of [
    [[{ code: "failed" }], 1],
    ["broken", 0],
  ] as const) {
    const scoped: ScopedOperations = {
      invoke: () => Promise.resolve({ outcome: "committed", value: { nodesWritten: 2, edgesWritten: 3, problems } }),
    };
    const result = await invokeRule(scoped, authority, WORKER_RULE, new AbortController().signal, () =>
      Promise.resolve(),
    );
    assert.deepEqual(result, { status: "completed", summary: { records: 5, errors } });
  }
});

void test("automation receipt preserves settlement and stop precedence", () => {
  assert.equal(statusOf({ outcome: "unknown" }, true, true), "unknown");
  assert.equal(statusOf({ outcome: "rolled_back" }, false, false), "failed");
  assert.equal(statusOf({ outcome: "rolled_back" }, true, true), "revoked");
  for (const status of ["failed", "partial", "cancelled", "skipped"]) {
    assert.equal(statusOf({ outcome: "committed", value: { status } }, false, false), status);
  }
  assert.equal(statusOf({ outcome: "committed", value: { status: "partial" } }, false, true), "cancelled");
  assert.equal(statusOf({ outcome: "committed", value: null }, false, false), "completed");
  assert.equal(statusOf({ outcome: "committed", value: { status: 42 } }, false, false), "completed");
  assert.equal(statusOf(null, false, false), "completed");
});

void test("failureOutcome returns failed with error reason instead of unknown", () => {
  assert.equal(failureStatus(new Error("Missing source"), false, false), "failed");
  assert.deepEqual(failureOutcome(new Error("Missing source"), false, false), {
    status: "failed",
    error: "Missing source",
  });
  assert.equal(failureStatus(new Error("Operation not found"), false, false), "denied");
  assert.equal(failureStatus(new Error("aborted"), false, true), "cancelled");
  assert.equal(failureStatus(new Error("revoked"), true, false), "revoked");
});

const WORKER_RULE: AutomationRule = {
  workspaceId: "ws-1",
  ruleId: "rule-1",
  revision: "rev-1",
  principalId: "user-1",
  name: "Fill from sources",
  enabled: true,
  trigger: { manual: true },
  operation: "fill.run",
  permissions: [],
};
const WORKER_RUN: AutomationRun = {
  workspaceId: "ws-1",
  runId: "run-1",
  ruleId: "rule-1",
  ruleRevision: "rev-1",
  principalId: "user-1",
  name: "Fill from sources",
  startedAt: "2026-12-24T19:08:55Z",
  status: "queued",
};

function makeWorkerHarness() {
  let finished: (AutomationRun & { status: string; finishedAt: string }) | undefined;
  let handler: ((job: Delivery, signal: AbortSignal, attempt: number) => Promise<void>) | undefined;
  const store = {
    schedules: () => Promise.resolve([]),
    getRule: () => Promise.resolve(WORKER_RULE),
    getRun: () => Promise.resolve(WORKER_RUN),
    claimRun: () => Promise.resolve({ ...WORKER_RUN, status: "running" as const }),
    appendProgress: () => Promise.resolve(true),
    finishRun: (value: AutomationRun & { status: string; finishedAt: string }) => {
      finished = value;
      return Promise.resolve(true);
    },
  } as unknown as AutomationStore;
  const queue = {
    enqueue: () => Promise.resolve(),
    consume: (_id: string, fn: typeof handler) => {
      handler = fn;
      return () => Promise.resolve();
    },
  } as unknown as Queue;
  return { store, queue, getFinished: () => finished, getHandler: () => handler };
}

void test("worker records failed status and error message when execute throws", async () => {
  const harness = makeWorkerHarness();
  const controller = new AbortController();
  startWorker(
    {
      signal: controller.signal,
      log: { log: () => {} },
      effect: (fn: () => unknown) => {
        fn();
      },
    } as unknown as Parameters<typeof startWorker>[0],
    { store: harness.store, queue: harness.queue },
    () => Promise.reject(new Error("source is required")),
    {} as ScopedOperations,
  );
  const handler = harness.getHandler();
  assert.ok(handler);
  await handler(
    {
      subscriptionId: RUN,
      event: { id: "run-1", workspaceId: "ws-1", topic: RUN, payload: null, occurredAt: "2026-12-24T19:08:55Z" },
    } as unknown as Delivery,
    controller.signal,
    0,
  );
  controller.abort();
  const finished = harness.getFinished();
  assert.ok(finished);
  assert.equal(finished.status, "failed");
  assert.equal(finished.error, "source is required");
});
