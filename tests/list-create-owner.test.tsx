import { afterEach, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement, type ReactElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type {
  UiComponentContext,
  UiComponentType,
  UiObjectBinding,
  UiRecordPickerItem,
  UiRecordPickerPage,
} from "../packages/contracts/ui/src/index.ts";
import { CreateRecordForm } from "../plugins/page/object/src/list-create.tsx";

if (typeof document === "undefined") GlobalRegistrator.register();

const activeRoots: ReturnType<typeof createRoot>[] = [];
afterEach(() => {
  while (activeRoots.length) activeRoots.pop()?.unmount();
  document.body.innerHTML = "";
});

const flush = async () => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 25));
  });
};

const str = (v: unknown): string => (typeof v === "string" ? v : "");

function makeBinding(): UiObjectBinding {
  return {
    owner: "use-case",
    prefix: "use-case",
    listOperation: "use-case.list",
    getOperation: "use-case.get",
    schemaOperation: "use-case.schema",
    createOperation: "use-case.create",
    updateOperation: "use-case.update",
    deleteOperation: "use-case.delete",
    collection: {
      id: "use-case",
      label: "Use cases",
      requiredOwner: "software-system",
      fields: [
        { key: "shortId", label: "Code", type: "text", required: true },
        { key: "title", label: "Name", type: "text", required: true },
      ],
    },
  } as unknown as UiObjectBinding;
}

function choiceMenuStub(p: Record<string, unknown>): ReactElement {
  const opts = (Array.isArray(p.options) ? p.options : []) as readonly { value: string; label: string }[];
  const current = opts.find((o) => o.value === str(p.value)) ?? opts[0];
  return createElement(
    "div",
    {
      "data-testid": str(p.testId) || "choice-menu",
      "data-value": str(p.value),
      "data-display": current?.label ?? "",
      "data-disabled-reason": str(p.disabledReason),
    },
    current?.label ?? "",
  );
}

function pickerItemButton(
  item: UiRecordPickerItem,
  selectedId: string,
  onSelect: ((id: string) => void) | undefined,
): ReactElement {
  return createElement(
    "button",
    {
      key: item.id,
      type: "button",
      "data-testid": `picker-item-${item.id}`,
      "aria-selected": item.id === selectedId,
      onClick: () => {
        onSelect?.(item.id);
      },
    },
    item.label,
  );
}

function pickerNextButton(page: UiRecordPickerPage | undefined, nextLabel: string): ReactElement | null {
  if (!page || page.offset + page.limit >= (page.total ?? 0)) return null;
  return createElement(
    "button",
    {
      type: "button",
      "data-testid": "picker-next",
      onClick: () => {
        page.onPage?.(page.offset + page.limit);
      },
    },
    nextLabel || "Next",
  );
}

function recordPickerStub(p: Record<string, unknown>): ReactElement {
  const items = (Array.isArray(p.items) ? p.items : []) as readonly UiRecordPickerItem[];
  const page = p.page as UiRecordPickerPage | undefined;
  const selectedId = str(p.selectedId);
  const onSelect = p.onSelect as ((id: string) => void) | undefined;
  const body =
    items.length === 0
      ? createElement("span", { "data-testid": "picker-empty" }, str(p.emptyText))
      : items.map((item) => pickerItemButton(item, selectedId, onSelect));
  return createElement(
    "div",
    {
      "data-testid": str(p.testId) || "record-picker",
      "data-selected-id": selectedId,
      "data-total": String(page?.total ?? items.length),
      "data-offset": String(page?.offset ?? 0),
    },
    body,
    pickerNextButton(page, str(p.nextLabel)),
  );
}

function fieldLabelStub(p: Record<string, unknown>): ReactElement {
  const err = p.error as { message?: string } | undefined;
  return createElement(
    "div",
    { "data-testid": "field-label" },
    p.children as ReactNode,
    err?.message ? createElement("span", { "data-testid": "field-error" }, err.message) : null,
  );
}

function buttonStub(p: Record<string, unknown>): ReactElement {
  return createElement(
    "button",
    {
      type: (str(p.type) || "button") as "button" | "submit",
      disabled: Boolean(p.disabled),
      "data-testid": str(p.testId) || str(p["data-testid"]),
      onClick: p.onClick as (() => void) | undefined,
    },
    p.children as ReactNode,
  );
}

const wrapChildren = (p: Record<string, unknown>): ReactElement =>
  createElement("div", null, p.children as ReactNode);

const STUB_MAP: Record<string, UiComponentType> = {
  "ui.form": (p: Record<string, unknown>) =>
    createElement(
      "form",
      { onSubmit: p.onSubmit as (e: Event) => void, "data-testid": "create-form" },
      p.children as ReactNode,
    ),
  "ui.form-layout": wrapChildren,
  "ui.form-actions": wrapChildren,
  "ui.alert": (p: Record<string, unknown>) => createElement("div", { role: "alert" }, p.children as ReactNode),
  "ui.field-label": fieldLabelStub,
  "ui.input": (p: Record<string, unknown>) =>
    createElement("input", {
      type: str(p.type) || "text",
      value: str(p.value),
      placeholder: str(p.placeholder),
      "data-testid": str(p["data-testid"]) || str(p.name),
      onChange: p.onChange as (e: unknown) => void,
    }),
  "ui.textarea": (p: Record<string, unknown>) =>
    createElement("textarea", {
      value: str(p.value),
      onChange: p.onChange as (e: unknown) => void,
    }),
  "ui.button": buttonStub,
  "ui.choice-menu": choiceMenuStub,
  "ui.record-picker": recordPickerStub,
};

function makeContext(opts: {
  readonly withPicker: boolean;
  readonly invoke: (op: string, input: Record<string, unknown>) => Promise<unknown>;
}): UiComponentContext {
  return {
    signal: new AbortController().signal,
    operations: [
      {
        name: "software-system.list",
        owner: "software-system",
        collection: { id: "software-system", label: "Software system", locales: {}, fields: [] },
      },
      { name: "software-system.search", owner: "software-system" },
    ],
    invoke: (op: string, input: unknown) => opts.invoke(op, (input ?? {}) as Record<string, unknown>),
    component: (name: string) => STUB_MAP[name] ?? ((() => createElement("div", null)) as unknown as UiComponentType),
    hasReactComponent: (name: string) => (name === "ui.record-picker" ? opts.withPicker : name in STUB_MAP),
    props: {},
  } as unknown as UiComponentContext;
}

function renderForm(context: UiComponentContext): HTMLDivElement {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  activeRoots.push(root);
  act(() => {
    root.render(
      createElement(CreateRecordForm, {
        context,
        binding: makeBinding(),
        operation: "use-case.create",
        onCancel: () => undefined,
        onSaved: () => undefined,
      }) as ReactElement,
    );
  });
  return container;
}

function makeSystems(count: number) {
  return Array.from({ length: count }, (_, idx) => ({
    id: `sys-${String(idx + 1)}`,
    title: `System ${String(idx + 1)}`,
  }));
}

async function submitForm(container: HTMLDivElement): Promise<void> {
  const form = container.querySelector('[data-testid="create-form"]') as HTMLFormElement;
  await act(async () => {
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await new Promise((resolve) => setTimeout(resolve, 25));
  });
}

test("single owner is auto-selected and submitted without opening the picker", async () => {
  const calls: { op: string; input: Record<string, unknown> }[] = [];
  const systems = makeSystems(1);
  const ctx = makeContext({
    withPicker: true,
    invoke: (op, input) => {
      calls.push({ op, input });
      if (op === "use-case.schema") return Promise.resolve({ keyEdge: { target: "software-system" }, fields: [] });
      if (op === "software-system.list") return Promise.resolve({ items: systems, total: 1 });
      if (op === "use-case.create") return Promise.resolve({ ok: true });
      return Promise.resolve({});
    },
  });
  const container = renderForm(ctx);
  await flush();

  const picker = container.querySelector('[data-testid="create-owner-select"]');
  expect(picker?.getAttribute("data-selected-id")).toBe("sys-1");

  await submitForm(container);
  const createCall = calls.find((c) => c.op === "use-case.create");
  expect(createCall?.input.ownerId).toBe("sys-1");
});

test("multiple owners start unselected in choice-menu fallback and block submit", async () => {
  const calls: { op: string; input: Record<string, unknown> }[] = [];
  const systems = makeSystems(2);
  const ctx = makeContext({
    withPicker: false,
    invoke: (op, input) => {
      calls.push({ op, input });
      if (op === "use-case.schema") return Promise.resolve({ keyEdge: { target: "software-system" }, fields: [] });
      if (op === "software-system.list") return Promise.resolve({ items: systems, total: 2 });
      return Promise.resolve({});
    },
  });
  const container = renderForm(ctx);
  await flush();

  const choice = container.querySelector('[data-testid="create-owner-select"]');
  expect(choice?.getAttribute("data-value")).toBe("");
  expect(choice?.getAttribute("data-display")).not.toBe("System 1");

  await submitForm(container);
  expect(calls.some((c) => c.op === "use-case.create")).toBe(false);
  expect(container.querySelector('[data-testid="field-error"]')?.textContent).toBeTruthy();
});

test("paginates past 200 owners and submits the 201st owner id", async () => {
  const calls: { op: string; input: Record<string, unknown> }[] = [];
  const systems = makeSystems(205);
  const ctx = makeContext({
    withPicker: true,
    invoke: (op, input) => {
      calls.push({ op, input });
      if (op === "use-case.schema") return Promise.resolve({ keyEdge: { target: "software-system" }, fields: [] });
      if (op === "software-system.list") {
        const offset = Number(input.offset ?? 0);
        const limit = Number(input.limit ?? 50);
        return Promise.resolve({ items: systems.slice(offset, offset + limit), total: systems.length });
      }
      if (op === "use-case.create") return Promise.resolve({ ok: true });
      return Promise.resolve({});
    },
  });
  const container = renderForm(ctx);
  await flush();

  for (let page = 0; page < 4; page += 1) {
    const next = container.querySelector('[data-testid="picker-next"]') as HTMLButtonElement;
    expect(next).toBeTruthy();
    await act(async () => {
      next.click();
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
  }

  const item201 = container.querySelector('[data-testid="picker-item-sys-201"]') as HTMLButtonElement;
  expect(item201).toBeTruthy();
  await act(async () => {
    item201.click();
    await new Promise((resolve) => setTimeout(resolve, 10));
  });

  await submitForm(container);
  const createCall = calls.find((c) => c.op === "use-case.create");
  expect(createCall?.input.ownerId).toBe("sys-201");
});

test("renders distinct empty and load-failure states", async () => {
  const emptyCtx = makeContext({
    withPicker: true,
    invoke: (op) => {
      if (op === "use-case.schema") return Promise.resolve({ keyEdge: { target: "software-system" }, fields: [] });
      if (op === "software-system.list") return Promise.resolve({ items: [], total: 0 });
      return Promise.resolve({});
    },
  });
  const emptyContainer = renderForm(emptyCtx);
  await flush();
  expect(emptyContainer.querySelector('[data-testid="picker-empty"]')?.textContent).toBeTruthy();
  expect(emptyContainer.querySelector('[data-testid="field-error"]')).toBeNull();

  const failCtx = makeContext({
    withPicker: true,
    invoke: (op) => {
      if (op === "use-case.schema") return Promise.resolve({ keyEdge: { target: "software-system" }, fields: [] });
      if (op === "software-system.list") return Promise.reject(new Error("boom"));
      return Promise.resolve({});
    },
  });
  const failContainer = renderForm(failCtx);
  await flush();
  expect(failContainer.querySelector('[data-testid="field-error"]')?.textContent).toBeTruthy();
});
