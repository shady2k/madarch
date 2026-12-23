import "./dom.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { UiComponentContext } from "../packages/contracts/ui/src/index.ts";
import { PRODUCT_MANAGEMENT_PRESET } from "../plugins/preset/product-management/src/index.ts";
import { mountReactComponent } from "../plugins/interface/web/src/react-mount.tsx";
import { createComponentLookup } from "../plugins/interface/web/src/react-registry.tsx";
import Alert from "../plugins/ui/alert/src/browser.tsx";
import Skeleton from "../plugins/ui/skeleton/src/browser.tsx";
import Badge from "../plugins/ui/badge/src/browser.tsx";
import Button from "../plugins/ui/button/src/browser.tsx";
import Card from "../plugins/ui/card/src/browser.tsx";
import FilterBar from "../plugins/ui/filter-bar/src/browser.tsx";
import Input from "../plugins/ui/input/src/browser.tsx";
import Header from "../plugins/ui/page-header/src/browser.tsx";
import Tabs from "../plugins/ui/tabs/src/browser.tsx";
import Automations from "../plugins/page/automations/src/browser.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function context(overrides?: Partial<UiComponentContext>): UiComponentContext {
  const components = {
    "ui.alert": Alert,
    "ui.skeleton": Skeleton,
    "ui.badge": Badge,
    "ui.button": Button,
    "ui.card": Card,
    "ui.filter-bar": FilterBar,
    "ui.input": Input,
    "ui.page-header": Header,
    "ui.tabs": Tabs,
  };
  const component = createComponentLookup(
    new Map(Object.entries(components).map(([id, render]) => [id, { render, framework: "react" as const }])),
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
    assert.match(root.textContent, /source.changed/);
    assert.match(root.textContent, /1 (of|из) 1/);
    assert.doesNotMatch(root.textContent, /Create|Создать/);
    const runs = root.querySelectorAll<HTMLElement>('[role="tab"]')[1];
    assert.ok(runs);
    await SharedReact.act(async () => {
      runs.click();
      await Promise.resolve();
    });
    assert.match(root.textContent, /Completed|Выполнено/);
    assert.doesNotMatch(root.textContent, /source.changed/);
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
