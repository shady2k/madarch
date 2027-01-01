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

function pickerBody(
  items: readonly UiRecordPickerItem[],
  selectedId: string,
  onSelect: ((id: string) => void) | undefined,
  loading: boolean,
  loadingText: string,
  emptyText: string,
): ReactElement | readonly ReactElement[] {
  if (items.length > 0) return items.map((item) => pickerItemButton(item, selectedId, onSelect));
  return createElement(
    "span",
    { "data-testid": loading ? "picker-loading" : "picker-empty" },
    loading ? loadingText || "Loading" : emptyText,
  );
}

function pickerSearchTrigger(onQueryChange: ((q: string) => void) | undefined): ReactElement | null {
  if (!onQueryChange) return null;
  return createElement(
    "button",
    {
      type: "button",
      "data-testid": "picker-trigger-search",
      onClick: () => {
        onQueryChange("System 2");
      },
    },
    "Search",
  );
}

function recordPickerStub(p: Record<string, unknown>): ReactElement {
  const items = (Array.isArray(p.items) ? p.items : []) as readonly UiRecordPickerItem[];
  const page = p.page as UiRecordPickerPage | undefined;
  const selectedId = str(p.selectedId);
  const loading = Boolean(p.loading);
  const body = pickerBody(
    items,
    selectedId,
    p.onSelect as ((id: string) => void) | undefined,
    loading,
    str(p.loadingText),
    str(p.emptyText),
  );
  return createElement(
    "div",
    {
      "data-testid": str(p.testId) || "record-picker",
      "data-selected-id": selectedId,
      "data-loading": String(loading),
      "data-total": String(page?.total ?? items.length),
      "data-offset": String(page?.offset ?? 0),
    },
    pickerSearchTrigger(p.onQueryChange as ((q: string) => void) | undefined),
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

const wrapChildren = (p: Record<string, unknown>): ReactElement => createElement("div", null, p.children as ReactNode);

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

const createSchemaReply = { schema: { keyEdge: { target: "software-system" }, fields: [] } };

function createdOwner(input?: Record<string, unknown>) {
  const write = (input?.writes as { type: string; action: string; input: { ownerId?: string } }[] | undefined)?.[0];
  expect(write?.type).toBe("use-case");
  expect(write?.action).toBe("create");
  return write?.input.ownerId;
}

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
      if (op === "graph.types") return Promise.resolve(createSchemaReply);
      if (op === "software-system.list") return Promise.resolve({ items: systems, total: 1 });
      if (op === "graph.write") return Promise.resolve({ outcome: "committed" });
      return Promise.resolve({});
    },
  });
  const container = renderForm(ctx);
  await flush();

  const picker = container.querySelector('[data-testid="create-owner-select"]');
  expect(picker?.getAttribute("data-selected-id")).toBe("sys-1");

  await submitForm(container);
  const createCall = calls.find((c) => c.op === "graph.write");
  expect(createdOwner(createCall?.input)).toBe("sys-1");
});

test("multiple owners start unselected in choice-menu fallback and block submit", async () => {
  const calls: { op: string; input: Record<string, unknown> }[] = [];
  const systems = makeSystems(2);
  const ctx = makeContext({
    withPicker: false,
    invoke: (op, input) => {
      calls.push({ op, input });
      if (op === "graph.types") return Promise.resolve(createSchemaReply);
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
  expect(calls.some((c) => c.op === "graph.write")).toBe(false);
  expect(container.querySelector('[data-testid="field-error"]')?.textContent).toBeTruthy();
});

test("paginates past 200 owners and submits the 201st owner id", async () => {
  const calls: { op: string; input: Record<string, unknown> }[] = [];
  const systems = makeSystems(205);
  const ctx = makeContext({
    withPicker: true,
    invoke: (op, input) => {
      calls.push({ op, input });
      if (op === "graph.types") return Promise.resolve(createSchemaReply);
      if (op === "software-system.list") {
        const offset = Number(input.offset ?? 0);
        const limit = Number(input.limit ?? 50);
        return Promise.resolve({ items: systems.slice(offset, offset + limit), total: systems.length });
      }
      if (op === "graph.write") return Promise.resolve({ outcome: "committed" });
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
  const createCall = calls.find((c) => c.op === "graph.write");
  expect(createdOwner(createCall?.input)).toBe("sys-201");
});

test("renders distinct empty and load-failure states", async () => {
  const emptyCtx = makeContext({
    withPicker: true,
    invoke: (op) => {
      if (op === "graph.types") return Promise.resolve(createSchemaReply);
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
      if (op === "graph.types") return Promise.resolve(createSchemaReply);
      if (op === "software-system.list") return Promise.reject(new Error("boom"));
      return Promise.resolve({});
    },
  });
  const failContainer = renderForm(failCtx);
  await flush();
  const failError = failContainer.querySelector('[data-testid="field-error"]')?.textContent;
  const failEmpty = failContainer.querySelector('[data-testid="picker-empty"]')?.textContent;
  expect(failError).toBeTruthy();
  expect(failEmpty).not.toBe(failError);
});

async function clickAndWait(container: HTMLDivElement, testId: string, ms = 10): Promise<void> {
  const el = container.querySelector(`[data-testid="${testId}"]`) as HTMLButtonElement;
  expect(el).toBeTruthy();
  await act(async () => {
    el.click();
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

function expectLoadingWithoutItem(container: HTMLDivElement, itemId: string): void {
  const picker = container.querySelector('[data-testid="create-owner-select"]');
  expect(picker?.getAttribute("data-loading")).toBe("true");
  expect(picker?.getAttribute("data-selected-id")).toBe("");
  expect(container.querySelector(`[data-testid="picker-item-${itemId}"]`)).toBeNull();
}

function deferPayload(payload: unknown, onDefer: (resolve: () => void) => void): Promise<unknown> {
  return new Promise((resolve) => {
    onDefer(() => {
      resolve(payload);
    });
  });
}

function deferredListResponse(
  input: Record<string, unknown>,
  systems: ReturnType<typeof makeSystems>,
  opToDefer: "page2" | "search",
  onDefer: (resolve: () => void) => void,
): Promise<unknown> {
  const offset = Number(input.offset ?? 0);
  const payload = { items: systems.slice(offset, offset + Number(input.limit ?? 50)), total: systems.length };
  return opToDefer === "page2" && offset > 0 ? deferPayload(payload, onDefer) : Promise.resolve(payload);
}

function deferredInvoke(
  calls: { op: string; input: Record<string, unknown> }[],
  systems: ReturnType<typeof makeSystems>,
  opToDefer: "page2" | "search",
  onDefer: (resolve: () => void) => void,
) {
  return (op: string, input: Record<string, unknown>): Promise<unknown> => {
    calls.push({ op, input });
    if (op === "graph.types") return Promise.resolve(createSchemaReply);
    if (op === "graph.write") return Promise.resolve({ outcome: "committed" });
    if (op === "software-system.search" && opToDefer === "search") {
      return deferPayload({ items: [systems[1]], total: 1 }, onDefer);
    }
    if (op === "software-system.list") return deferredListResponse(input, systems, opToDefer, onDefer);
    return Promise.resolve({});
  };
}

function deferredOwnerContext(
  calls: { op: string; input: Record<string, unknown> }[],
  systems: ReturnType<typeof makeSystems>,
  opToDefer: "page2" | "search",
) {
  let resolveDeferred: (() => void) | undefined;
  const ctx = makeContext({
    withPicker: true,
    invoke: deferredInvoke(calls, systems, opToDefer, (fn) => {
      resolveDeferred = fn;
    }),
  });
  return {
    ctx,
    resolve: async () => {
      await act(async () => {
        resolveDeferred?.();
        await new Promise((r) => setTimeout(r, 25));
      });
    },
  };
}

test("clears stale rows while next page request is deferred and prevents selecting them", async () => {
  const calls: { op: string; input: Record<string, unknown> }[] = [];
  const { ctx, resolve } = deferredOwnerContext(calls, makeSystems(60), "page2");
  const container = renderForm(ctx);
  await flush();

  expect(container.querySelector('[data-testid="picker-item-sys-1"]')).toBeTruthy();
  await clickAndWait(container, "picker-next");
  expectLoadingWithoutItem(container, "sys-1");
  expect(container.querySelector('[data-testid="picker-loading"]')).toBeTruthy();

  await submitForm(container);
  expect(calls.some((c) => c.op === "graph.write")).toBe(false);

  await resolve();
  await clickAndWait(container, "picker-item-sys-51");
  await submitForm(container);
  expect(createdOwner(calls.find((c) => c.op === "graph.write")?.input)).toBe("sys-51");
});

test("clears stale rows while deferred search request is in flight", async () => {
  const calls: { op: string; input: Record<string, unknown> }[] = [];
  const { ctx, resolve } = deferredOwnerContext(calls, makeSystems(2), "search");
  const container = renderForm(ctx);
  await flush();

  await clickAndWait(container, "picker-item-sys-1");
  await clickAndWait(container, "picker-trigger-search");
  expectLoadingWithoutItem(container, "sys-1");

  await resolve();
  await clickAndWait(container, "picker-item-sys-2");
  await submitForm(container);
  expect(createdOwner(calls.find((c) => c.op === "graph.write")?.input)).toBe("sys-2");
});
