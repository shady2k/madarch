import "../plugins/renderer/mermaid/src/dom-init.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createRequestId,
  invokeFormWrite,
  record,
  type UiComponentContext,
  type UiInputProps,
  type UiReactComponentProps,
} from "../packages/contracts/ui/src/index.ts";
import { invoke } from "../plugins/interface/web/src/operations-client.ts";
import { mountReactComponent } from "../plugins/interface/web/src/react-mount.tsx";
import { createComponentLookup } from "../plugins/interface/web/src/react-registry.tsx";
import Alert from "../plugins/ui/alert/src/browser.tsx";
import Badge from "../plugins/ui/badge/src/browser.tsx";
import Button from "../plugins/ui/button/src/browser.tsx";
import Card from "../plugins/ui/card/src/browser.tsx";
import ChoiceMenu from "../plugins/ui/choice-menu/src/browser.tsx";
import Form from "../plugins/ui/form/src/browser.tsx";
import { createEntityTask, entityTask } from "../plugins/entity/task/src/index.ts";
import { checkCreate } from "../plugins/view/collection/src/check-create.ts";
import { buildCreateInput, parseEntitySchema } from "../plugins/view/collection/src/schema-form.ts";
import { resolveScope, withOperations } from "./wiki-data-operations.ts";
import { CreateEntityForm } from "../plugins/view/collection/src/create-form.tsx";
import { ObjectEditForm } from "../plugins/view/object-page/src/edit-form.tsx";
import { AddRelationForm } from "../plugins/view/object-page/src/relation-add-form.tsx";
import { RelationsEditor } from "../plugins/view/object-page/src/relations-editor.tsx";
import { parseEditSchema } from "../plugins/view/object-page/src/schema-edit.ts";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = SharedReact.createElement;
const act = (run: () => void) =>
  SharedReact.act(async () => {
    run();
    await Promise.resolve();
  });
const schema = { fields: ["title"], key: ["title"], relations: { out: ["blocks"] } };
const parsed = parseEditSchema(schema);
const edge = { relationType: "blocks", fromId: "source", toId: "target" };
const noop = () => {};
const common = { prefix: "entry", onCancel: noop };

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
};

type Action = keyof typeof forms;
const forms = {
  create: (context: UiComponentContext) =>
    h(CreateEntityForm, { ...common, context, label: "Entries", markdownFields: {}, onCreated: noop }),
  update: (context: UiComponentContext) =>
    h(ObjectEditForm, {
      ...common,
      context,
      id: "source",
      entity: { title: "Original" },
      schema: parsed,
      onSaved: noop,
    }),
  "relation.link": (context: UiComponentContext) =>
    h(AddRelationForm, { ...common, context, entityId: "source", schema: parsed, onLinked: noop }),
  "relation.unlink": (context: UiComponentContext) =>
    h(RelationsEditor, { ...common, context, entityId: "source", schema: null, outgoing: [edge], onChanged: noop }),
};

function mount(action: Action, transport: UiComponentContext["invoke"]) {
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
  return document.body.appendChild(mountReactComponent(({ context: ctx }) => forms[action](ctx), context));
}

function fill(host: HTMLElement, selector: string, value: string) {
  const input = host.querySelector<HTMLInputElement>(selector);
  assert.ok(input);
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function click(host: HTMLElement, selector = 'button[type="submit"]') {
  const button = host.querySelector<HTMLButtonElement>(selector);
  assert.ok(button);
  button.click();
}

async function withAction(
  action: Action,
  transport: UiComponentContext["invoke"],
  check: (host: HTMLElement) => Promise<void>,
) {
  const parent = document.body;
  await act(() => {
    mount(action, transport);
  });
  const host = parent.lastElementChild;
  assert.ok(host instanceof HTMLElement);
  try {
    await check(host);
  } finally {
    host.remove();
  }
}

void test("all four write actions send distinct request IDs without randomUUID", async (t) => {
  const source = globalThis.crypto;
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "crypto");
  assert.ok(descriptor);
  t.after(() => {
    Object.defineProperty(globalThis, "crypto", descriptor);
  });
  Object.defineProperty(globalThis, "crypto", {
    configurable: true,
    value: { getRandomValues: source.getRandomValues.bind(source), randomUUID: undefined },
  });
  const ids = new Set<string>();
  for (const action of ["create", "update", "relation.link", "relation.unlink"] as const) {
    const calls: [string, unknown][] = [];
    await withAction(
      action,
      (name, input) => {
        calls.push([name, input]);
        return Promise.resolve({ outcome: "committed" });
      },
      async (host) => {
        if (action !== "relation.unlink")
          await act(() => {
            fill(host, "input", action === "relation.link" ? "target" : "Draft");
          });
        await act(() => {
          click(host, action === "relation.unlink" ? "li button" : undefined);
        });
        assert.equal(calls.length, 1);
        const call = calls.at(0);
        assert.ok(call);
        assert.equal(call[0], `entry.${action}`);
        const id = record(call[1])?.requestId;
        assert.ok(typeof id === "string" && id.length > 0 && !ids.has(id));
        ids.add(id);
      },
    );
  }
  assert.equal(ids.size, 4);
  Object.defineProperty(globalThis, "crypto", { value: undefined, configurable: true });
  const fallback = Array.from({ length: 16 }, createRequestId);
  assert.equal(new Set(fallback).size, fallback.length);
  assert.ok(fallback.every(Boolean));
});

for (const action of ["create", "update"] as const) {
  void test(`${action} allows correcting an HTTP 422 without checking the write outcome`, async (t) => {
    const writes: unknown[] = [];
    const fetch = t.mock.method(globalThis, "fetch", (_url: unknown, init?: RequestInit) => {
      assert.ok(typeof init?.body === "string");
      writes.push(JSON.parse(init.body));
      const reply =
        writes.length === 1 ? new Response(null, { status: 422 }) : Response.json({ value: { outcome: "committed" } });
      return Promise.resolve(reply);
    });
    await withAction(action, invoke, async (host) => {
      await act(() => {
        fill(host, "input", "Invalid");
      });
      await act(() => {
        click(host);
      });
      assert.match(host.textContent, /failed to (create|update)/i);
      assert.doesNotMatch(host.textContent, /check current state/i);
      await act(() => {
        fill(host, "input", "Corrected");
      });
      await act(() => {
        click(host);
      });
      assert.equal(fetch.mock.callCount(), 2);
      const [first, second] = writes.map(record);
      assert.ok(first?.requestId && second?.requestId);
      assert.notEqual(first.requestId, second.requestId);
      assert.equal(action === "create" ? second.title : record(second.patch)?.title, "Corrected");
    });
  });
}

void test("only definite client refusals permit changing an unreconciled request", async () => {
  const fail = (status: number) => invokeFormWrite(() => Promise.reject(Object.assign(new Error(), { status })));
  for (const status of [400, 403, 404, 415, 422]) assert.equal(await fail(status), "rejected");
  for (const status of [408, 500, 502, 504]) assert.equal(await fail(status), "unknown");
  assert.equal(await invokeFormWrite(() => Promise.resolve({ entity: {} })), "unknown");
});

void test("task creation reconciles the submitted ID even when an unrelated task has the same title", () =>
  withOperations([["task", entityTask, createEntityTask({ resolveScope })]], async (dispatch) => {
    const schema = parseEntitySchema("task", await dispatch("task.schema", {}));
    const input = buildCreateInput(schema, { title: "Same title" });
    const context = {
      invoke: dispatch,
      signal: new AbortController().signal,
      operations: [
        {
          name: "task.list",
          owner: "task",
          description: "",
          collection: {
            space: "Tasks",
            label: "Tasks",
            columns: ["title"],
            detail: { operation: "task.get", idField: "id", inputField: "id", entityField: "entity" },
          },
        },
      ],
    };
    await dispatch("task.create", { requestId: "other", id: "unrelated", title: "Same title" });
    assert.equal(await checkCreate(context, schema, input), "create-absent");
    await dispatch("task.create", input);
    assert.equal(await checkCreate(context, schema, input), "create-present");
  }));
