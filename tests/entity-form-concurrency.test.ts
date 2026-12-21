import "../plugins/renderer/mermaid/src/dom-init.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { UiComponentContext, UiInputProps, UiReactComponentProps } from "../packages/contracts/ui/src/index.ts";
import { createEntityTask, entityTask } from "../plugins/entity/task/src/index.ts";
import { mountReactComponent } from "../plugins/interface/web/src/react-mount.tsx";
import { createComponentLookup } from "../plugins/interface/web/src/react-registry.tsx";
import Alert from "../plugins/ui/alert/src/browser.tsx";
import Button from "../plugins/ui/button/src/browser.tsx";
import Card from "../plugins/ui/card/src/browser.tsx";
import Form from "../plugins/ui/form/src/browser.tsx";
import { ObjectEditForm } from "../plugins/view/object-page/src/edit-form.tsx";
import { parseEditSchema } from "../plugins/view/object-page/src/schema-edit.ts";
import { act, click, fill } from "./entity-form-http-fixture.ts";
import { SharedReact } from "./ui-platform-widgets.ts";
import { resolveScope, withOperations } from "./wiki-data-operations.ts";

const h = SharedReact.createElement;
function Input({ props }: UiReactComponentProps<UiInputProps>) {
  const { onChange, ...attributes } = props ?? {};
  return h("input", { ...attributes, onInput: onChange });
}
const widgets = {
  "ui.alert": Alert,
  "ui.button": Button,
  "ui.card": Card,
  "ui.form": Form,
  "ui.field-label": Form,
  "ui.input": Input,
};
const original = { id: "task-1", title: "Original", version: 1 };
const operations: UiComponentContext["operations"] = [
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
];
function mountEdit(
  invoke: UiComponentContext["invoke"],
  onSaved: () => void,
  prefix = "task",
  entity: Readonly<Record<string, unknown>> = original,
) {
  const context: UiComponentContext = {
    instanceId: "concurrent-edit",
    componentId: "test",
    signal: new AbortController().signal,
    component: createComponentLookup(
      new Map(Object.entries(widgets).map(([id, render]) => [id, { render, framework: "react" }])),
    ),
    operations,
    invoke,
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
  };
  return mountReactComponent(
    ({ context: ctx }) =>
      h(ObjectEditForm, {
        context: ctx,
        prefix,
        id: original.id,
        entity,
        onSaved,
        onCancel: () => {},
        schema: parseEditSchema({ fields: ["title"] }),
      }),
    context,
  );
}

const submit = (host: HTMLElement) =>
  act(() => {
    click(host);
  });

void test("retry after a 503 and a read of v1 preserves a concurrent task edit", () =>
  withOperations([["task", entityTask, createEntityTask({ resolveScope })]], async (invoke) => {
    const { id } = original;
    await invoke("task.create", { requestId: "create", id, title: original.title });
    const calls: [string, unknown][] = [];
    const onSaved = test.mock.fn();
    const host = mountEdit(async (name, input) => {
      calls.push([name, input]);
      if (calls.length === 1) throw Object.assign(new Error("Service unavailable"), { status: 503 });
      return invoke(name, input);
    }, onSaved);
    try {
      await act(() => {
        document.body.append(host);
      });
      await act(() => {
        fill(host, "input", "Draft");
      });
      await submit(host);
      assert.match(host.textContent, /write outcome is unknown/i);
      await submit(host);
      assert.match(host.textContent, /try saving again/i);
      await invoke("task.update", { requestId: "other", id, patch: { title: "Other" } });
      await submit(host);
      const { entity } = await invoke<{ entity: { title: string; version: number } }>("task.get", { id });
      assert.equal(entity.title, "Other");
      assert.equal(entity.version, 2);
      assert.equal(host.querySelector("input")?.value, "Draft");
      assert.match(host.textContent, /record changed/i);
      assert.equal(onSaved.mock.callCount(), 0);
      assert.deepEqual(calls[2], calls[0]);
      assert.deepEqual(calls[1], ["task.get", { id }]);
    } finally {
      host.remove();
    }
  }));

for (const prefix of ["task", "adr", "component", "diagram"]) {
  void test(`${prefix} form refuses a write without a valid original version`, async () => {
    for (const version of [undefined, "1", 0, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      const onSaved = test.mock.fn();
      const invoke = test.mock.fn(() => Promise.resolve({ outcome: "committed" }));
      const entity = version === undefined ? { title: original.title } : { title: original.title, version };
      const host = mountEdit(invoke, onSaved, prefix, entity);
      try {
        await act(() => {
          document.body.append(host);
        });
        await act(() => {
          fill(host, "input", "Draft");
        });
        await submit(host);
        assert.equal(invoke.mock.callCount(), 0);
        assert.equal(onSaved.mock.callCount(), 0);
        assert.equal(host.querySelector("input")?.value, "Draft");
        assert.match(host.textContent, /record changed/i);
      } finally {
        host.remove();
      }
    }
  });
}
