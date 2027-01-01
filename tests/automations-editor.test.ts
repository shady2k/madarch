import "./dom.ts";
import { graphRow, type GraphRow } from "../packages/contracts/graph/src/index.ts";
import PageLoading from "../plugins/ui/page-loading/src/browser.tsx";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { UiComponentContext } from "../packages/contracts/ui/src/index.ts";
import { mountReactComponent } from "../plugins/interface/web/src/react-mount.tsx";
import { createComponentLookup } from "../plugins/interface/web/src/react-registry.tsx";
import { PRODUCT_MANAGEMENT_PRESET } from "../plugins/preset/product-management/src/index.ts";
import Alert from "../plugins/ui/alert/src/browser.tsx";
import AutomationWorkspace from "../plugins/ui/automation-workspace/src/browser.tsx";
import ConfirmationPanel from "../plugins/ui/confirmation-panel/src/browser.tsx";
import Badge from "../plugins/ui/badge/src/browser.tsx";
import Button from "../plugins/ui/button/src/browser.tsx";
import CollectionView from "../plugins/ui/collection-view/src/browser.tsx";
import FilterBar from "../plugins/ui/filter-bar/src/browser.tsx";
import Form from "../plugins/ui/form/src/browser.tsx";
import Input from "../plugins/ui/input/src/browser.tsx";
import Header from "../plugins/ui/page-header/src/browser.tsx";
import Dialog from "../plugins/ui/dialog/src/browser.tsx";
import Table from "../plugins/ui/table/src/browser.tsx";
import Tabs from "../plugins/ui/tabs/src/browser.tsx";
import Automations from "../plugins/page/automations/src/browser.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const COMPONENTS = {
  "ui.alert": Alert,
  "ui.automation-workspace": AutomationWorkspace,
  "ui.confirmation-panel": ConfirmationPanel,
  "ui.badge": Badge,
  "ui.button": Button,
  "ui.collection-view": CollectionView,
  "ui.field-label": Form,
  "ui.form-actions": Form,
  "ui.form-layout": Form,
  "ui.form-field": Form,
  "ui.filter-bar": FilterBar,
  "ui.form": Form,
  "ui.input": (wp: Parameters<typeof Input>[0]) => {
    const { onChange, ...rest } = wp.props ?? {};
    return Input({
      ...wp,
      props: { ...rest, onInput: onChange } as NonNullable<Parameters<typeof Input>[0]["props"]>,
    });
  },
  "ui.page-header": Header,
  "ui.dialog": Dialog,
  "ui.page-loading": PageLoading,
  "ui.table": Table,
  "ui.tabs": Tabs,
};

const createRule = { name: "automation.rule.create", owner: "automation-operations", description: "Create rule" };

function context(invoke: UiComponentContext["invoke"]): UiComponentContext {
  const component = createComponentLookup(
    new Map(Object.entries(COMPONENTS).map(([id, render]) => [id, { render, framework: "react" as const }])),
  );
  return {
    component,
    operations: [
      { name: "automation.rule.list", owner: "automation-operations", description: "List rules" },
      { name: "automation.run.list", owner: "automation-operations", description: "List runs" },
      createRule,
    ],
    props: { automations: PRODUCT_MANAGEMENT_PRESET.views.automations },
    componentId: "page.automations",
    instanceId: "automations-main",
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
    route: ["automations"],
    signal: new AbortController().signal,
    invoke,
  };
}

const setInput = async (input: HTMLInputElement, value: string) => {
  await SharedReact.act(() => {
    input.value = value;
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
};

const submitForm = async (form: HTMLFormElement) => {
  await SharedReact.act(async () => {
    form.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
    await Promise.resolve();
  });
};

async function openCreateForm(root: Element) {
  const createBtn = [...root.querySelectorAll("button")].find((b) => /Create|Создать/.test(b.textContent));
  assert.ok(createBtn);
  await SharedReact.act(() => {
    createBtn.click();
  });
  const form = document.body.querySelector("form");
  const jsonInput = [...document.body.querySelectorAll<HTMLInputElement>("form input")].at(-1);
  const saveBtn = document.body.querySelector<HTMLButtonElement>('form button[type="submit"]');
  assert.ok(form && jsonInput && saveBtn);
  return { form, jsonInput, saveBtn };
}

void test("automation rule editor catches invalid JSON, shows save error, and recovers on valid input", async () => {
  const calls: { op: string; input: GraphRow }[] = [];
  const ctx = context((op, input) => {
    calls.push({ op, input: graphRow.parse(input ?? {}) });
    return Promise.resolve({ items: [] });
  });
  const root = document.createElement("main");
  document.body.append(root);
  try {
    await SharedReact.act(async () => {
      root.append(mountReactComponent(Automations, ctx));
      await Promise.resolve();
    });
    const { form, jsonInput, saveBtn } = await openCreateForm(root);
    await setInput(jsonInput, "{");
    assert.equal(document.activeElement, jsonInput);
    assert.equal(jsonInput.getAttribute("aria-invalid"), "true");
    assert.match(document.body.textContent, /valid JSON|корректным JSON/);
    await submitForm(form);
    assert.equal(calls.filter((c) => c.op === createRule.name).length, 0);
    assert.equal(saveBtn.disabled, false);
    assert.match(document.body.textContent, /Could not save the change|Не удалось сохранить/);
    await setInput(jsonInput, '{"a":1}');
    await submitForm(form);
    const saved = calls.filter((c) => c.op === createRule.name);
    assert.equal(saved.length, 1);
    assert.deepEqual(saved[0]?.input.input, { a: 1 });
  } finally {
    root.remove();
    document.body.replaceChildren();
  }
});
