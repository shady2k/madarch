import "../plugins/renderer/mermaid/src/dom-init.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { UiComponentContext } from "../packages/contracts/ui/src/index.ts";
import { mountReactComponent } from "../plugins/interface/web/src/react-mount.tsx";
import { createComponentLookup } from "../plugins/interface/web/src/react-registry.tsx";
import Badge from "../plugins/ui/badge/src/browser.tsx";
import Button from "../plugins/ui/button/src/browser.tsx";
import Input from "../plugins/ui/input/src/browser.tsx";
import Header from "../plugins/ui/page-header/src/browser.tsx";
import Tabs from "../plugins/ui/tabs/src/browser.tsx";
import Automations from "../plugins/view/automations/src/browser.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function context(): UiComponentContext {
  const components = {
    "ui.badge": Badge,
    "ui.button": Button,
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
    operations: [],
    componentId: "view.automations",
    instanceId: "automations-main",
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
    route: ["automations"],
    signal: new AbortController().signal,
    invoke: (name) => Promise.resolve({ items: name === "automation.rule.list" ? [rule] : [run] }),
  };
}

void test("automation tabs render persisted records and hide unauthorized actions", async () => {
  const root = document.createElement("main");
  document.body.append(root);
  try {
    await SharedReact.act(async () => {
      root.append(mountReactComponent(Automations, context()));
      await Promise.resolve();
    });
    assert.match(root.textContent, /Repository fill/);
    assert.match(root.textContent, /source.changed/);
    assert.match(root.textContent, /1 (of|из) 1/);
    assert.doesNotMatch(root.textContent, /Create|Создать/);
    const runs =
      root.querySelectorAll<HTMLElement>('[role="tab"]')[1] ??
      [...root.querySelectorAll("button")].find((item) => /Runs|Запуски/.test(item.textContent));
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
