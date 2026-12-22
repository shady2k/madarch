import "../plugins/renderer/mermaid/src/dom-init.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { UiComponentContext, UiInputProps, UiReactComponentProps } from "../packages/contracts/ui/src/index.ts";
import { mountReactComponent } from "../plugins/interface/web/src/react-mount.tsx";
import { createComponentLookup } from "../plugins/interface/web/src/react-registry.tsx";
import Alert from "../plugins/ui/alert/src/browser.tsx";
import Button from "../plugins/ui/button/src/browser.tsx";
import Card from "../plugins/ui/card/src/browser.tsx";
import Form from "../plugins/ui/form/src/browser.tsx";
import { CreateEntityForm } from "../plugins/view/collection/src/create-form.tsx";
import { ObjectEditForm } from "../plugins/view/object-page/src/edit-form.tsx";
import { parseEditSchema } from "../plugins/view/object-page/src/schema-edit.ts";
import { SharedReact } from "./ui-platform-widgets.ts";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const schema = { key: ["identifier"], fields: ["identifier", "title"] };
const lostResponse = Symbol("lost response");
const ownerTitle = "Owner title";
const original = { id: "entry-1", identifier: "K-1", title: "Original", version: 1 };
function TestInput({ props }: UiReactComponentProps<UiInputProps>) {
  const { onChange, ...attributes } = props ?? {};
  // Happy DOM dispatches the native input event without React’s text-input change wiring.
  return SharedReact.createElement("input", { ...attributes, onInput: onChange });
}
const registry = {
  "ui.alert": Alert,
  "ui.button": Button,
  "ui.card": Card,
  "ui.form": Form,
  "ui.field-label": Form,
  "ui.input": TestInput,
};
type Kind = "create" | "update";
function operations(resolver: boolean): UiComponentContext["operations"] {
  return [
    ...(resolver ? [{ name: "entry.resolve", owner: "entry", description: "" }] : []),
    {
      name: "entry.list",
      owner: "entry",
      description: "",
      collection: {
        space: "Entries",
        label: "Entries",
        columns: ["title"],
        detail: { operation: "entry.get", idField: "id", inputField: "id", entityField: "entity" },
      },
    },
  ];
}
function setup(kind: Kind, receipt: unknown, read: unknown = null, resolver = true) {
  const calls: [string, unknown][] = [];
  const completed = test.mock.fn();
  const cancelled = test.mock.fn();
  let next = receipt;
  const context: UiComponentContext = {
    instanceId: "test",
    componentId: "test",
    signal: new AbortController().signal,
    component: createComponentLookup(
      new Map(Object.entries(registry).map(([id, render]) => [id, { render, framework: "react" }])),
    ),
    operations: operations(resolver),
    invoke: (name, input) => {
      calls.push([name, input]);
      if (name === "entry.schema") return Promise.resolve(schema);
      if (name !== `entry.${kind}`) return Promise.resolve(read);
      if (next === lostResponse) return Promise.reject(new Error("connection lost after write"));
      return Promise.resolve(next);
    },
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
  };
  return {
    context,
    calls,
    completed,
    cancelled,
    setReceipt(value: unknown) {
      next = value;
    },
  };
}
type Fixture = ReturnType<typeof setup>;
const h = SharedReact.createElement;
const act = (run: () => void) =>
  SharedReact.act(async () => {
    run();
    await Promise.resolve();
  });
function mountForm(kind: Kind, fixture: Fixture) {
  const common = { prefix: "entry", onCancel: fixture.cancelled };
  return mountReactComponent(
    ({ context }) =>
      kind === "create"
        ? h(CreateEntityForm, {
            ...common,
            context,
            label: "Entries",
            markdownFields: {},
            onCreated: fixture.completed,
          })
        : h(ObjectEditForm, {
            ...common,
            context,
            id: "entry-1",
            metadata: {
              label: "Entries",
              space: "Test",
              columns: [],
              locales: { en: { "field-title": ownerTitle } },
            },
            entity: original,
            schema: parseEditSchema(schema),
            onSaved: fixture.completed,
          }),
    fixture.context,
  );
}
function input(root: HTMLElement, field: string) {
  const node = root.querySelector<HTMLInputElement>(`input[name="${field}"]`);
  assert.ok(node, field);
  return node;
}
function fill(node: HTMLInputElement, value: string) {
  node.value = value;
  node.dispatchEvent(new Event("input", { bubbles: true }));
}
async function withForm(kind: Kind, fixture: Fixture, run: (root: HTMLElement) => Promise<void>) {
  const root = document.createElement("main");
  document.body.append(root);
  try {
    await act(() => {
      root.append(mountForm(kind, fixture));
    });
    await act(() => {
      if (kind === "create") fill(input(root, "identifier"), "K-1");
      fill(input(root, "title"), "Draft");
    });
    await run(root);
  } finally {
    root.remove();
  }
}
const submitButton = (root: HTMLElement) => {
  const button = root.querySelector<HTMLButtonElement>('button[type="submit"]');
  assert.ok(button);
  return button;
};
const submit = (root: HTMLElement) =>
  act(() => {
    submitButton(root).click();
  });
function assertDraft(root: HTMLElement, fixture: Fixture, message: RegExp) {
  assert.ok(root.querySelector("form"));
  assert.equal(input(root, "title").value, "Draft");
  assert.match(root.textContent, message);
  assert.equal(fixture.completed.mock.callCount(), 0);
  assert.equal(fixture.cancelled.mock.callCount(), 0);
}

for (const kind of ["create", "update"] as const) {
  for (const receipt of [{ outcome: "committed" }, { entity: original }]) {
    const protocol = "outcome" in receipt ? "committed" : "legacy";
    void test(`${kind} completes on a ${protocol} response`, () => {
      const fixture = setup(kind, receipt);
      return withForm(kind, fixture, async (root) => {
        if (kind === "update") assert.ok(root.textContent.includes(ownerTitle));
        await submit(root);
        assert.equal(fixture.completed.mock.callCount(), 1);
        assert.equal(fixture.cancelled.mock.callCount(), 0);
        assert.equal(fixture.calls.at(-1)?.[0], `entry.${kind}`);
      });
    });
  }

  void test(`${kind} retains its draft on rollback and can retry`, () => {
    const fixture = setup(kind, { outcome: "rolled_back" });
    return withForm(kind, fixture, async (root) => {
      await submit(root);
      assertDraft(root, fixture, /rolled back/i);
      const reply = Promise.withResolvers<unknown>();
      fixture.setReceipt(reply.promise);
      await submit(root);
      assert.doesNotMatch(root.textContent, /rolled back/i);
      assert.equal(submitButton(root).disabled, true);
      await act(() => {
        reply.resolve({ outcome: "committed" });
      });
      assert.equal(fixture.completed.mock.callCount(), 1);
      const writes = fixture.calls.filter(([name]) => name === `entry.${kind}`);
      assert.equal(writes.length, 2);
    });
  });
}
const cases = [
  ["create", "absent", null, "entry.resolve"],
  ["create", "present", { entity: original }, "entry.resolve"],
  ["create", "unconfirmed", { items: [], total: 0 }, "entry.list"],
  ["update", "absent", { entity: original }, "entry.get"],
  ["update", "present", { entity: { ...original, title: "Draft" } }, "entry.get"],
  ["update", "conflict", { entity: { ...original, title: "Other", version: 2 } }, "entry.get"],
] as const;
const readInputs = {
  "entry.resolve": { identifier: "K-1" },
  "entry.list": { limit: 500, offset: 0 },
  "entry.get": { id: "entry-1" },
};

for (const [kind, name, read, operation] of cases) {
  void test(`${kind} checks an unknown write and finds ${name}`, () => {
    const receipt = name === "absent" ? null : { outcome: "unknown" };
    const fixture = setup(kind, receipt, read, operation === "entry.resolve");
    if (name === "present") fixture.setReceipt(lostResponse);
    return withForm(kind, fixture, async (root) => {
      await submit(root);
      assertDraft(root, fixture, /write outcome is unknown/i);
      assert.match(submitButton(root).textContent, /check current state/i);
      await submit(root);
      assert.deepEqual(fixture.calls.at(-1), [operation, readInputs[operation]]);
      const message = /try saving again|already contains|matching record exists|could not confirm|record changed/i;
      assertDraft(root, fixture, message);
      assert.equal(fixture.calls.filter(([call]) => call === `entry.${kind}`).length, 1);
      fixture.setReceipt({ outcome: "committed" });
      if (name === "absent") {
        assert.match(submitButton(root).textContent, /^Save/);
        await submit(root);
        assert.equal(fixture.completed.mock.callCount(), 1);
        const payloads = fixture.calls.filter(([call]) => call === `entry.${kind}`).map(([, input]) => input);
        assert.equal(payloads.length, 2);
        assert.deepEqual(payloads[0], payloads[1]);
      } else {
        assert.match(submitButton(root).textContent, /check current state/i);
        await submit(root);
        assert.deepEqual(fixture.calls.at(-1), [operation, readInputs[operation]]);
        assert.equal(fixture.calls.filter(([call]) => call === `entry.${kind}`).length, 1);
        assert.equal(fixture.completed.mock.callCount(), 0);
      }
    });
  });
}
