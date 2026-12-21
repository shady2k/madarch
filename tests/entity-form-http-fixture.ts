import "../plugins/renderer/mermaid/src/dom-init.ts";
import assert from "node:assert/strict";
import type { UiComponentContext, UiInputProps, UiReactComponentProps } from "../packages/contracts/ui/src/index.ts";
import { mountReactComponent } from "../plugins/interface/web/src/react-mount.tsx";
import { createComponentLookup } from "../plugins/interface/web/src/react-registry.tsx";
import Alert from "../plugins/ui/alert/src/browser.tsx";
import Badge from "../plugins/ui/badge/src/browser.tsx";
import Button from "../plugins/ui/button/src/browser.tsx";
import Card from "../plugins/ui/card/src/browser.tsx";
import ChoiceMenu from "../plugins/ui/choice-menu/src/browser.tsx";
import Form from "../plugins/ui/form/src/browser.tsx";
import { CreateEntityForm } from "../plugins/view/collection/src/create-form.tsx";
import { ObjectEditForm } from "../plugins/view/object-page/src/edit-form.tsx";
import { AddRelationForm } from "../plugins/view/object-page/src/relation-add-form.tsx";
import { RelationsEditor } from "../plugins/view/object-page/src/relations-editor.tsx";
import { parseEditSchema } from "../plugins/view/object-page/src/schema-edit.ts";
import RelationsView from "../plugins/view/relations/src/browser.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = SharedReact.createElement;
export const act = (run: () => void | Promise<void>) =>
  SharedReact.act(async () => {
    await run();
  });
const schema = { fields: ["title"], key: ["title"], relations: { out: ["blocks"] } };
const parsed = parseEditSchema(schema);
export const edge = { relationType: "blocks", fromId: "source", toId: "target" };
const common = { prefix: "entry", onCancel: () => {} };

function TestInput({ props }: UiReactComponentProps<UiInputProps>) {
  const { onChange, ...attributes } = props ?? {};
  return h("input", { ...attributes, onInput: onChange });
}

const widgets = {
  "ui.alert": Alert,
  "ui.badge": Badge,
  "ui.button": Button,
  "ui.card": Card,
  "ui.choice-menu": ChoiceMenu,
  "ui.field-label": Form,
  "ui.form": Form,
  "ui.input": TestInput,
  "view.relations": RelationsView,
};

export type Action = keyof typeof forms;
const forms = {
  create: (context: UiComponentContext, onSuccess: () => void) =>
    h(CreateEntityForm, { ...common, context, label: "Entries", markdownFields: {}, onCreated: onSuccess }),
  update: (context: UiComponentContext, onSuccess: () => void) =>
    h(ObjectEditForm, {
      ...common,
      context,
      id: "source",
      entity: { title: "Original", version: 1 },
      schema: parsed,
      onSaved: onSuccess,
    }),
  "relation.link": (context: UiComponentContext, onSuccess: () => void, relation: typeof edge) =>
    h(AddRelationForm, { ...common, context, entityId: relation.fromId, schema: parsed, onLinked: onSuccess }),
  "relation.unlink": (context: UiComponentContext, onSuccess: () => void, relation: typeof edge) =>
    h(RelationsEditor, {
      ...common,
      context,
      entityId: relation.fromId,
      schema: null,
      outgoing: [relation],
      onChanged: onSuccess,
    }),
};

function mount(action: Action, transport: UiComponentContext["invoke"], onSuccess: () => void, relation: typeof edge) {
  const context: UiComponentContext = {
    instanceId: "http-test",
    componentId: "http-test",
    signal: new AbortController().signal,
    component: createComponentLookup(
      new Map(Object.entries(widgets).map(([id, render]) => [id, { render, framework: "react" }])),
    ),
    operations: ["entry.relation.unlink", "entry.resolve"].map((name) => ({ name, owner: "entry", description: "" })),
    invoke: (name, input, signal) =>
      name === "entry.schema" ? Promise.resolve(schema) : transport(name, input, signal),
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
  };
  return document.body.appendChild(
    mountReactComponent(({ context: ctx }) => forms[action](ctx, onSuccess, relation), context),
  );
}

export function fill(host: HTMLElement, selector: string, value: string) {
  const input = host.querySelector<HTMLInputElement>(selector);
  assert.ok(input);
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

export function click(host: HTMLElement, selector = 'button[type="submit"]') {
  const button = host.querySelector<HTMLButtonElement>(selector);
  assert.ok(button);
  button.click();
}

export async function withAction(
  action: Action,
  transport: UiComponentContext["invoke"],
  check: (host: HTMLElement) => Promise<void>,
  onSuccess = () => {},
  relation = edge,
) {
  const parent = document.body;
  await act(() => {
    mount(action, transport, onSuccess, relation);
  });
  const host = parent.lastElementChild;
  assert.ok(host instanceof HTMLElement);
  try {
    await check(host);
  } finally {
    host.remove();
  }
}

export function clickAction(host: HTMLElement, label: string) {
  return act(() => {
    const button = [...host.querySelectorAll("button")].find((item) => item.textContent === label);
    assert.ok(button, `Expected visible action: ${label}`);
    button.click();
  });
}

export async function submitRelation(
  host: HTMLElement,
  action: "relation.link" | "relation.unlink",
  target = edge.toId,
) {
  if (action === "relation.link")
    await act(() => {
      fill(host, "input", target);
    });
  await act(() => {
    click(host, action === "relation.unlink" ? "li button" : undefined);
  });
}
