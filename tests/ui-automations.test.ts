import "./dom.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { OperationDescriptor } from "../packages/contracts/operations/src/index.ts";
import type { UiComponentContext, UiShellProps } from "../packages/contracts/ui/src/index.ts";
import { PRODUCT_MANAGEMENT_PRESET } from "../plugins/preset/product-management/src/index.ts";
import { mountReactComponent } from "../plugins/interface/web/src/react-mount.tsx";
import { createComponentLookup } from "../plugins/interface/web/src/react-registry.tsx";
import { loadSlots } from "../plugins/interface/web/src/slots.ts";
import { WorkspaceApp } from "../plugins/interface/web/src/workspace-app.tsx";
import Form from "../plugins/ui/form/src/browser.tsx";
import Alert from "../plugins/ui/alert/src/browser.tsx";
import AutomationWorkspace from "../plugins/ui/automation-workspace/src/browser.tsx";
import ConfirmationPanel from "../plugins/ui/confirmation-panel/src/browser.tsx";
import Skeleton from "../plugins/ui/skeleton/src/browser.tsx";
import Badge from "../plugins/ui/badge/src/browser.tsx";
import Button from "../plugins/ui/button/src/browser.tsx";
import Card from "../plugins/ui/card/src/browser.tsx";
import CollectionMessage from "../plugins/ui/collection-message/src/browser.tsx";
import CollectionView from "../plugins/ui/collection-view/src/browser.tsx";
import Dialog from "../plugins/ui/dialog/src/browser.tsx";
import DefinitionList from "../plugins/ui/definition-list/src/browser.tsx";
import Disclosure from "../plugins/ui/disclosure/src/browser.tsx";
import FilterBar from "../plugins/ui/filter-bar/src/browser.tsx";
import Input from "../plugins/ui/input/src/browser.tsx";
import Header from "../plugins/ui/page-header/src/browser.tsx";
import Table from "../plugins/ui/table/src/browser.tsx";
import Tabs from "../plugins/ui/tabs/src/browser.tsx";
import Automations from "../plugins/page/automations/src/browser.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const COMPONENTS = {
  "ui.alert": Alert,
  "ui.automation-workspace": AutomationWorkspace,
  "ui.confirmation-panel": ConfirmationPanel,
  "ui.skeleton": Skeleton,
  "ui.page-loading": Skeleton,
  "ui.badge": Badge,
  "ui.button": Button,
  "ui.card": Card,
  "ui.collection-message": CollectionMessage,
  "ui.collection-view": CollectionView,
  "ui.dialog": Dialog,
  "ui.definition-list": DefinitionList,
  "ui.disclosure": Disclosure,
  "ui.filter-bar": FilterBar,
  "ui.input": Input,
  "ui.page-header": Header,
  "ui.table": Table,
  "ui.tabs": Tabs,
};

function context(overrides?: Partial<UiComponentContext>): UiComponentContext {
  const component = createComponentLookup(
    new Map(Object.entries(COMPONENTS).map(([id, render]) => [id, { render, framework: "react" as const }])),
  );
  const rule = {
    ruleId: "rule",
    name: "Repository fill",
    enabled: true,
    trigger: { topic: "source.changed" },
    operation: "fill.run",
  };
  const run = { ruleId: "rule", runId: "run", name: rule.name, status: "completed", startedAt: "2026-12-21T11:18:00Z" };
  return {
    component,
    operations: [
      { name: "automation.rule.list", owner: "automation-operations", description: "List rules" },
      { name: "automation.run.list", owner: "automation-operations", description: "List runs" },
    ],
    props: { automations: PRODUCT_MANAGEMENT_PRESET.views.automations },
    componentId: "page.automations",
    instanceId: "automations-main",
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
    route: ["automations"],
    signal: new AbortController().signal,
    invoke: (name) => Promise.resolve({ items: name === "automation.rule.list" ? [rule] : [run] }),
    ...overrides,
  };
}

void test("automation tabs render persisted records, hide unauthorized actions, and use token styling", async () => {
  const root = document.createElement("main");
  document.body.append(root);
  try {
    await SharedReact.act(async () => {
      root.append(mountReactComponent(Automations, context()));
      await Promise.resolve();
    });
    assert.ok(!root.querySelector("section")?.className.split(/\s+/).includes("px-2"));
    assert.ok(!root.innerHTML.includes("opacity-75"));
    assert.ok(root.innerHTML.includes("text-secondary") && root.innerHTML.includes("tabular-nums"));
    assert.match(root.textContent, /Repository fill/);
    assert.match(root.textContent, /On event/);
    assert.match(root.textContent, /1 (of|из) 1/);
    assert.doesNotMatch(root.textContent, /Create|Создать/);
    const runs = root.querySelectorAll<HTMLElement>('[role="tab"]')[1];
    assert.ok(runs);
    await SharedReact.act(async () => {
      runs.click();
      await Promise.resolve();
    });
    assert.match(root.textContent, /Completed|Выполнено/);
    assert.doesNotMatch(root.textContent, /On event/);
  } finally {
    root.remove();
  }
});

void test("empty automations hide toolbar and show honest state; create button only shows on rules tab", async () => {
  const ctx = context({
    operations: [
      { name: "automation.rule.list", owner: "automation-operations", description: "List rules" },
      { name: "automation.run.list", owner: "automation-operations", description: "List runs" },
      { name: "automation.rule.create", owner: "automation-operations", description: "Create" },
    ],
    invoke: () => Promise.resolve({ items: [] }),
  });
  const root = document.createElement("main");
  document.body.append(root);
  try {
    await SharedReact.act(async () => {
      root.append(mountReactComponent(Automations, ctx));
      await Promise.resolve();
    });
    assert.match(root.textContent, /No rules yet|Правил пока нет/);
    assert.doesNotMatch(root.textContent, /No results|Ничего не найдено|0 (of|из) 0/);
    assert.equal(root.querySelector("input"), null);
    assert.match(root.textContent, /Create|Создать/);
    const runs = root.querySelectorAll<HTMLElement>('[role="tab"]')[1];
    assert.ok(runs);
    await SharedReact.act(() => {
      runs.click();
    });
    assert.match(root.textContent, /No runs yet|Запусков пока нет/);
    assert.doesNotMatch(root.textContent, /Create|Создать|No results|Ничего не найдено|0 (of|из) 0/);
    assert.equal(root.querySelector("input"), null);
  } finally {
    root.remove();
  }
});

function queuedContext(ctx: UiComponentContext, response: Promise<unknown>, seen: string[]): UiComponentContext {
  return {
    ...ctx,
    operations: [
      { name: "automation.rule.list", owner: "automation-operations", description: "List rules" },
      { name: "automation.run.list", owner: "automation-operations", description: "List runs" },
      { name: "automation.run.cancel", owner: "automation-operations", description: "Cancel" },
    ],
    invoke: (name) => {
      seen.push(name);
      if (name === "automation.run.cancel") return response;
      if (name === "automation.run.list")
        return Promise.resolve({ items: [{ runId: "queued", name: "Pending", status: "queued" }] });
      return ctx.invoke(name, {}, ctx.signal);
    },
  };
}
void test("queued runs stay visible under the active filter and cancellation errors are shown", async () => {
  const ctx = context();
  const root = document.createElement("main");
  document.body.append(root);
  const response = Promise.withResolvers<unknown>();
  const seen: string[] = [];
  try {
    await SharedReact.act(async () => {
      root.append(mountReactComponent(Automations, queuedContext(ctx, response.promise, seen)));
      await Promise.resolve();
    });
    const button = (label: RegExp) => {
      const match = [...root.querySelectorAll("button")].find((item) => label.test(item.textContent));
      assert.ok(match);
      return match;
    };
    await SharedReact.act(() => {
      const tab = root.querySelectorAll<HTMLElement>('[role="tab"]')[1];
      assert.ok(tab);
      tab.click();
    });
    await SharedReact.act(() => {
      button(/^(Filters|Фильтры)$/).click();
    });
    const cancel = button(/Cancel run|Отменить запуск/);
    await SharedReact.act(() => {
      cancel.click();
    });
    assert.equal(cancel.disabled, true);
    assert.equal(seen.filter((op) => op === "automation.run.cancel").length, 1);
    await SharedReact.act(async () => {
      response.reject(new Error("Unavailable"));
      await Promise.resolve();
    });
    assert.equal(cancel.disabled, false);
    assert.match(root.textContent, /Could not save the change|Не удалось сохранить/);
  } finally {
    root.remove();
  }
});

void test("automations skip requests when bindings or list operations are missing", async () => {
  const seen: string[] = [];
  const invoke: UiComponentContext["invoke"] = (name) => {
    seen.push(name);
    return Promise.resolve({ items: [] });
  };
  for (const overrides of [{ props: undefined }, { operations: [] }] as Partial<UiComponentContext>[]) {
    const root = document.createElement("main");
    await SharedReact.act(async () => {
      root.append(mountReactComponent(Automations, context({ invoke, ...overrides })));
      await Promise.resolve();
    });
    assert.deepEqual(seen, []);
    assert.match(root.textContent, /Could not load automations|Не удалось загрузить автоматизации/);
  }
});

const INITIAL_RULE = {
  ruleId: "r-off",
  revision: "rev-1",
  name: "Sources sync",
  enabled: false,
  trigger: { topic: "source.changed" },
  operation: "fill.run",
  input: { sourceId: "s-1" },
};
const TOGGLE_OPS = [
  { name: "automation.rule.list", owner: "automation-operations", description: "List rules" },
  { name: "automation.run.list", owner: "automation-operations", description: "List runs" },
  { name: "automation.rule.update", owner: "automation-operations", description: "Update rule" },
  { name: "automation.run.start", owner: "automation-operations", description: "Start run" },
];
function applyToggleUpdate(
  current: typeof INITIAL_RULE,
  input: unknown,
  calls: { op: string; input: unknown }[],
  failUpdate?: Error,
): typeof INITIAL_RULE {
  if (failUpdate) throw failUpdate;
  const patch = input as { revision?: string; enabled?: boolean };
  if (patch.revision !== current.revision) throw new Error("Automation rule changed");
  const updates = calls.filter((c) => c.op === "automation.rule.update").length;
  return { ...current, enabled: Boolean(patch.enabled), revision: `rev-${String(updates + 1)}` };
}
function toggleContext(
  calls: { op: string; input: unknown }[],
  opts?: { delayRefresh?: () => Promise<unknown>; failUpdate?: Error },
) {
  let currentRule = INITIAL_RULE;
  let listCount = 0;
  const invoke: UiComponentContext["invoke"] = async (name, input) => {
    calls.push({ op: name, input });
    if (name === "automation.rule.list") {
      listCount += 1;
      if (listCount > 1 && opts?.delayRefresh) await opts.delayRefresh();
      return { items: [currentRule] };
    }
    if (name === "automation.rule.update") {
      currentRule = applyToggleUpdate(currentRule, input, calls, opts?.failUpdate);
      return { outcome: "committed", value: { ...currentRule } };
    }
    return { items: [] };
  };
  return {
    get rule() {
      return currentRule;
    },
    set rule(next: typeof INITIAL_RULE) {
      currentRule = next;
    },
    ctx: context({ operations: TOGGLE_OPS, invoke }),
  };
}

void test("rule row renders switch toggle next to title, sends partial update, persists state, and exposes accessible disabled reason", async () => {
  const calls: { op: string; input: unknown }[] = [];
  const state = toggleContext(calls);
  const root = document.createElement("main");
  document.body.append(root);
  try {
    await SharedReact.act(async () => {
      root.append(mountReactComponent(Automations, state.ctx));
      await Promise.resolve();
    });
    assert.ok(root.querySelector('[data-testid="collection-view"]'));
    const toggle = root.querySelector<HTMLButtonElement>('button[role="switch"]');
    assert.ok(toggle);
    assert.equal(toggle.getAttribute("aria-checked"), "false");
    const runBtn = [...root.querySelectorAll("button")].find((b) => /Run|Запустить/.test(b.textContent));
    assert.ok(runBtn);
    assert.equal(runBtn.disabled, true);
    const describedBy = runBtn.getAttribute("aria-describedby");
    assert.ok(describedBy, "disabled Run button must link its reason via aria-describedby");
    const reasonEl = root.querySelector<HTMLElement>(`#${CSS.escape(describedBy)}`);
    assert.ok(reasonEl);
    assert.equal(reasonEl.tabIndex, 0, "disabled reason must be keyboard focusable");
    assert.match(reasonEl.textContent, /Enable the rule first|Сначала включите правило/);

    await SharedReact.act(async () => {
      toggle.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    const updateCalls = calls.filter((c) => c.op === "automation.rule.update");
    assert.equal(updateCalls.length, 1);
    assert.deepEqual(updateCalls[0]?.input, { id: "r-off", revision: "rev-1", enabled: true });
    assert.equal(toggle.getAttribute("aria-checked"), "true");
    assert.equal(runBtn.disabled, false);
  } finally {
    root.remove();
  }
});

void test("rule toggle updates checked state and revision immediately even while list refresh is delayed", async () => {
  const calls: { op: string; input: unknown }[] = [];
  let releaseRefresh!: () => void;
  const delayed = new Promise<void>((resolve) => {
    releaseRefresh = resolve;
  });
  const state = toggleContext(calls, { delayRefresh: () => delayed });
  const root = document.createElement("main");
  document.body.append(root);
  try {
    await SharedReact.act(async () => {
      root.append(mountReactComponent(Automations, state.ctx));
      await Promise.resolve();
    });
    const toggle = root.querySelector<HTMLButtonElement>('button[role="switch"]');
    assert.ok(toggle);
    await SharedReact.act(async () => {
      toggle.click();
      await Promise.resolve();
    });
    assert.equal(toggle.getAttribute("aria-checked"), "true");
    await SharedReact.act(async () => {
      toggle.click();
      await Promise.resolve();
    });
    const updateCalls = calls.filter((c) => c.op === "automation.rule.update");
    assert.equal(updateCalls.length, 2);
    assert.deepEqual(updateCalls[1]?.input, { id: "r-off", revision: "rev-2", enabled: false });
    assert.equal(toggle.getAttribute("aria-checked"), "false");
    releaseRefresh();
  } finally {
    root.remove();
  }
});

void test("rule toggle conflict shows error reason in toast and refreshes actual rule state", async () => {
  const calls: { op: string; input: unknown }[] = [];
  const state = toggleContext(calls, { failUpdate: new Error("Automation rule changed") });
  const root = document.createElement("main");
  document.body.append(root);
  try {
    await SharedReact.act(async () => {
      root.append(mountReactComponent(Automations, state.ctx));
      await Promise.resolve();
    });
    const toggle = root.querySelector<HTMLButtonElement>('button[role="switch"]');
    assert.ok(toggle);
    // Simulate another tab having enabled the rule before our click
    state.rule = { ...state.rule, enabled: true, revision: "rev-other" };
    await SharedReact.act(async () => {
      toggle.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    const toast = root.querySelector('[data-testid="automation-toast"]');
    assert.ok(toast);
    assert.match(toast.textContent, /Automation rule changed/);
    assert.equal(toggle.getAttribute("aria-checked"), "true");
  } finally {
    root.remove();
  }
});

const WORKFLOW_READS = [
  "automation.rule.list",
  "automation.run.list",
  "events.catalog",
  "workspace.current",
  "connections.list",
];

function workflowSlots() {
  const react = { slot: "component", version: "1.0.0", framework: "react" } as const;
  return loadSlots([
    {
      slot: "page",
      version: "1.0.0",
      pageId: "automations",
      url: "/ui/automations-page.js",
      page: {
        id: "automations",
        title: "Automations",
        route: { prefix: "automations" },
        nodes: [
          {
            componentId: "page.automations",
            instanceId: "workflow",
            props: { automations: PRODUCT_MANAGEMENT_PRESET.views.automations },
          },
        ],
      },
    },
    ...Object.entries({ ...COMPONENTS, "page.automations": Automations, "ui.form": Form }).map(
      ([componentId, render]) => ({ ...react, componentId, render, url: `/ui/${componentId}.js` }),
    ),
    {
      ...react,
      componentId: "test.shell",
      url: "/ui/shell.js",
      render: ({ props }: { props?: UiShellProps }) =>
        SharedReact.createElement(
          "main",
          { "data-tab-title": props?.pageTitles?.["#automations/r-off/run"] },
          props?.children as ReactNode,
        ),
    },
  ]);
}

function workflowOperations(): OperationDescriptor[] {
  const names = [...WORKFLOW_READS, "automation.run.start", "fill.run"];
  return names.map((name) => ({
    name,
    owner: "test",
    description: name,
    ...(name === "fill.run"
      ? {
          dispatch: {
            fields: [],
            locales: {},
            sourceSelection: { operation: "connections.list", page: "sources", path: ["source", "id"] },
          },
        }
      : {}),
  }));
}

void test("WorkspaceApp keeps run parameters and all five workflow reads when the tab title changes", async () => {
  const oldFetch = globalThis.fetch;
  const oldHash = location.hash;
  const requests: { name: string; signal: AbortSignal | null | undefined }[] = [];
  globalThis.fetch = ((input, init) => {
    const href = input instanceof Request ? input.url : input;
    const url = new URL(href, "http://localhost");
    if (url.pathname === "/api/operations") return Promise.resolve(Response.json(workflowOperations()));
    const name = url.searchParams.get("name") ?? "";
    requests.push({ name, signal: init?.signal });
    // Hold duplicate list requests so the original feedback loop cannot hang the test.
    if (name === "automation.rule.list" && requests.filter((request) => request.name === name).length > 2)
      return new Promise(() => undefined);
    return Promise.resolve(Response.json({ value: { items: name === "automation.rule.list" ? [INITIAL_RULE] : [] } }));
  }) as typeof fetch;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    history.replaceState(null, "", "#automations/r-off/run");
    await SharedReact.act(() => {
      root.render(SharedReact.createElement(WorkspaceApp, { slots: workflowSlots(), rootComponentId: "test.shell" }));
    });
    await SharedReact.act(async () => {
      await Promise.resolve();
    });
    const counts = WORKFLOW_READS.map((op) => requests.filter(({ name }) => name === op).length);
    assert.deepEqual(counts, [1, 1, 1, 1, 1], host.textContent);
    assert.ok(requests.every(({ signal }) => signal?.aborted === false));
    assert.match(host.querySelector("main")?.dataset.tabTitle ?? "", /^Sources sync · /);
    assert.ok(host.querySelector("form"));
  } finally {
    await SharedReact.act(() => {
      root.unmount();
    });
    globalThis.fetch = oldFetch;
    history.replaceState(null, "", oldHash || location.pathname);
    host.remove();
  }
});
