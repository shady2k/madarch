import { afterEach, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import type { UiComponentContext, UiComponentType } from "../packages/contracts/ui/src/index.ts";
import type { LoadedObjectModel } from "../plugins/page/object/src/model.ts";
import { ObjectEditForm } from "../plugins/page/object/src/object-edit.tsx";

if (typeof document === "undefined") GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const activeRoots: ReturnType<typeof createRoot>[] = [];
afterEach(() => {
  while (activeRoots.length) activeRoots.pop()?.unmount();
  document.body.innerHTML = "";
});

const str = (v: unknown): string => (typeof v === "string" ? v : "");

let lastInputOnChange: ((event: { readonly target: { readonly value: string } }) => void) | undefined;

function makeStubs(): Record<string, UiComponentType> {
  return {
    "ui.card": (p: Record<string, unknown>) => createElement("div", { "data-card": str(p.title) }, p.content as never),
    "ui.form": (p: Record<string, unknown>) =>
      createElement("form", { onSubmit: p.onSubmit as (e: Event) => void }, p.children as never),
    "ui.alert": (p: Record<string, unknown>) =>
      createElement("div", { role: "alert", "data-variant": str(p.variant) }, str(p.children)),
    "ui.field-label": (p: Record<string, unknown>) => createElement("label", null, p.children as never),
    "ui.input": (p: Record<string, unknown>) => {
      lastInputOnChange = p.onChange as typeof lastInputOnChange;
      return createElement("input", {
        type: str(p.type) || "text",
        value: str(p.value),
        disabled: Boolean(p.disabled),
        onChange: p.onChange as never,
      });
    },
    "ui.textarea": (p: Record<string, unknown>) =>
      createElement("textarea", {
        value: str(p.value),
        disabled: Boolean(p.disabled),
        onChange: p.onChange as never,
      }),
    "ui.button": (p: Record<string, unknown>) =>
      createElement(
        "button",
        { type: str(p.type) || "button", disabled: Boolean(p.disabled), onClick: p.onClick as never },
        str(p.children),
      ),
  };
}

function makeLoaded(revision = 2): LoadedObjectModel {
  return {
    prefix: "item",
    binding: {
      owner: "item",
      listOperation: "item.list",
      schemaOperation: "item.schema",
      detailOperation: "item.get",
      idField: "id",
      inputField: "id",
      collection: {
        space: "work",
        label: "Items",
        columns: ["title"],
        locales: { en: { "field-title": "Title" } },
      },
    },
    model: { ref: { entityKind: "item", id: "i1" }, title: "Original title", revision, sections: [] },
    rawSchema: {
      entityType: "item",
      kind: "item",
      titleField: "title",
      fieldRules: { title: { type: "text" } },
      fields: ["title"],
    },
    rawEntity: { id: "i1", entityType: "item", version: revision, title: "Original title" },
    translation: {
      contentLanguage: "en",
      targetLang: null,
      overlayRevision: 0,
      rawEntries: {},
      entries: {},
      states: {},
    },
  } as unknown as LoadedObjectModel;
}

function makeCtx(invoke: UiComponentContext["invoke"]): UiComponentContext {
  const stubs = makeStubs();
  return {
    instanceId: "obj-edit-test",
    componentId: "page.object",
    operations: [],
    signal: new AbortController().signal,
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
    invoke,
    hasReactComponent: (id) => Object.hasOwn(stubs, id),
    component: <P extends object>(id: string) => stubs[id] as UiComponentType<P>,
  };
}

function mountForm(ctx: UiComponentContext, loaded: LoadedObjectModel, onSaved: () => void) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  activeRoots.push(root);
  act(() => {
    root.render(createElement(ObjectEditForm, { context: ctx, loaded, onCancel: () => {}, onSaved, plain: true }));
  });
  return {
    host,
    input: host.querySelector("input") as HTMLInputElement,
    form: host.querySelector("form") as HTMLFormElement,
  };
}

function setInputValue(_input: HTMLInputElement, value: string) {
  act(() => {
    lastInputOnChange?.({ target: { value } });
  });
}

async function submitForm(form: HTMLFormElement) {
  await act(async () => {
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await Promise.resolve();
    await Promise.resolve();
  });
}

const findButton = (host: HTMLElement, text: string) =>
  Array.from(host.querySelectorAll("button")).find((b) => b.textContent === text);

function makeLostCommitServer() {
  const calls: { op: string; input: Record<string, unknown> }[] = [];
  const receipts = new Map<string, { outcome: "committed"; entity: { id: string; version: number; title: string } }>();
  let effects = 0;
  const invoke: UiComponentContext["invoke"] = (op, rawInput) => {
    const input = rawInput as Record<string, unknown>;
    calls.push({ op, input });
    const key = String(input.requestId);
    const existing = receipts.get(key);
    if (existing) return Promise.resolve(existing);
    effects += 1;
    const receipt = {
      outcome: "committed" as const,
      entity: { id: String(input.id), version: Number(input.expectedVersion) + 1, title: "Updated title" },
    };
    receipts.set(key, receipt);
    return Promise.reject(new Error("connection lost after commit"));
  };
  return { calls, invoke, effects: () => effects };
}

function expectUnknownBanner(host: HTMLElement, input: HTMLInputElement) {
  expect(host.querySelector('[role="alert"][data-variant="warning"]')).not.toBeNull();
  expect(host.querySelector('[role="alert"][data-variant="problem"]')).toBeNull();
  expect(input.disabled).toBe(true);
  expect(findButton(host, "Retry save")).toBeDefined();
  expect(findButton(host, "Edit as new change")).toBeDefined();
}

test("lost commit response preserves immutable envelope and idempotency key and recovers single receipt", async () => {
  const server = makeLostCommitServer();
  let savedCount = 0;
  const { host, input, form } = mountForm(makeCtx(server.invoke), makeLoaded(2), () => {
    savedCount += 1;
  });

  setInputValue(input, "Updated title");
  await submitForm(form);
  expect(server.effects()).toBe(1);
  expect(savedCount).toBe(0);
  const [firstCall] = server.calls;
  if (!firstCall) throw new Error("expected first call");
  expect(Object.isFrozen(firstCall.input)).toBe(true);
  expect(Object.isFrozen(firstCall.input.patch)).toBe(true);
  expectUnknownBanner(host, input);

  setInputValue(input, "Should be ignored");
  await submitForm(form);
  const [, secondCall] = server.calls;
  if (!secondCall) throw new Error("expected retry call");
  expect(secondCall.op).toBe(firstCall.op);
  expect(secondCall.input).toBe(firstCall.input);
  expect(secondCall.input.requestId).toBe(firstCall.input.requestId);
  expect(server.effects()).toBe(1);
  expect(savedCount).toBe(1);
  expect(host.querySelector('[role="alert"][data-variant="warning"]')).toBeNull();
});

test("explicit new intent clears pending key and issues a new idempotency key", async () => {
  const keys: string[] = [];
  const ctx = makeCtx((_op, rawInput) => {
    keys.push(String((rawInput as Record<string, unknown>).requestId));
    return keys.length === 1
      ? Promise.reject(new Error("network timeout"))
      : Promise.resolve({ outcome: "committed", entity: { id: "i1", version: 3 } });
  });
  let savedCount = 0;
  const { host, input, form } = mountForm(ctx, makeLoaded(2), () => {
    savedCount += 1;
  });

  setInputValue(input, "First edit");
  await submitForm(form);
  expect(host.querySelector('[role="alert"][data-variant="warning"]')).not.toBeNull();
  expect(input.disabled).toBe(true);

  const btn = findButton(host, "Edit as new change");
  expect(btn).toBeDefined();
  act(() => btn?.click());
  expect(host.querySelector('[role="alert"][data-variant="warning"]')).toBeNull();
  expect(input.disabled).toBe(false);

  setInputValue(input, "Second edit");
  await submitForm(form);
  expect(keys.length).toBe(2);
  expect(keys[1]).not.toBe(keys[0]);
  expect(savedCount).toBe(1);
});

test("definite rolled_back outcome clears pending key and shows problem alert", async () => {
  const keys: string[] = [];
  const ctx = makeCtx((_op, rawInput) => {
    keys.push(String((rawInput as Record<string, unknown>).requestId));
    return Promise.resolve(
      keys.length === 1
        ? { outcome: "rolled_back", conflict: "version" }
        : { outcome: "committed", entity: { id: "i1", version: 3 } },
    );
  });
  let savedCount = 0;
  const { host, input, form } = mountForm(ctx, makeLoaded(2), () => {
    savedCount += 1;
  });

  setInputValue(input, "Conflicted edit");
  await submitForm(form);
  expect(host.querySelector('[role="alert"][data-variant="warning"]')).toBeNull();
  expect(host.querySelector('[role="alert"][data-variant="problem"]')).not.toBeNull();
  expect(input.disabled).toBe(false);

  await submitForm(form);
  expect(keys.length).toBe(2);
  expect(keys[1]).not.toBe(keys[0]);
  expect(savedCount).toBe(1);
});
