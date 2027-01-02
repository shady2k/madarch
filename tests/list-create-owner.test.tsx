import { afterEach, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement, type ReactElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { graphRow, type GraphRow } from "../packages/contracts/graph/src/index.ts";
import { graphOperation } from "../packages/contracts/graph/src/operations.ts";
import type {
  UiComponentContext,
  UiObjectBinding,
  UiChoiceMenuProps,
  UiRecordPickerProps,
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

const str = (value: ReactNode): string => (typeof value === "string" ? value : "");
const systemList = { name: "software-system.list", owner: "software-system", description: "List software systems" };
const systemSearch = {
  name: "software-system.search",
  owner: "software-system",
  description: "Search software systems",
};

function makeBinding(): UiObjectBinding {
  return {
    owner: "use-case",
    entityKind: "use-case",
    listOperation: "use-case.list",
    schemaOperation: "use-case.schema",
    detail: { operation: "use-case.get", idField: "id", inputField: "id" },
    canUpdate: true,
    collection: {
      space: "architecture",
      label: "Use cases",
      columns: ["shortId", "title"],
      requiredOwner: "software-system",
    },
  };
}

function choiceMenuStub(p: UiChoiceMenuProps): ReactElement {
  const current = p.options.find((option) => option.value === p.value) ?? p.options[0];
  return createElement(
    "div",
    {
      "data-testid": p.testId || "choice-menu",
      "data-value": p.value,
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

function recordPickerStub(p: UiRecordPickerProps): ReactElement {
  const { items, page } = p;
  const selectedId = str(p.selectedId);
  const loading = Boolean(p.loading);
  const body = pickerBody(items, selectedId, p.onSelect, loading, str(p.loadingText), str(p.emptyText));
  return createElement(
    "div",
    {
      "data-testid": str(p.testId) || "record-picker",
      "data-selected-id": selectedId,
      "data-loading": String(loading),
      "data-total": String(page?.total ?? items.length),
      "data-offset": String(page?.offset ?? 0),
    },
    pickerSearchTrigger(p.onQueryChange),
    body,
    pickerNextButton(page, str(p.nextLabel)),
  );
}

type StubProps = {
  children?: ReactNode;
  type?: "button" | "submit" | "reset";
  disabled?: boolean;
  testId?: string;
  "data-testid"?: string;
  onClick?: React.MouseEventHandler<HTMLButtonElement> | undefined;
  onSubmit?: (event: { preventDefault: () => void }) => void;
  error?: { message?: string };
  value?: string;
  placeholder?: string;
  name?: string;
  onChange?: React.ChangeEventHandler<HTMLInputElement | HTMLTextAreaElement> | undefined;
};

function fieldLabelStub(p: StubProps): ReactElement {
  const err = p.error;
  return createElement(
    "div",
    { "data-testid": "field-label" },
    p.children,
    err?.message ? createElement("span", { "data-testid": "field-error" }, err.message) : null,
  );
}

function buttonStub(p: StubProps): ReactElement {
  return createElement(
    "button",
    {
      type: p.type || "button",
      disabled: Boolean(p.disabled),
      "data-testid": str(p.testId) || str(p["data-testid"]),
      onClick: p.onClick,
    },
    p.children,
  );
}

const wrapChildren = (p: StubProps): ReactElement => createElement("div", null, p.children);

const STUB_MAP: Readonly<Record<string, (props: object) => ReactElement>> = {
  "ui.form": (p: StubProps) =>
    createElement("form", { onSubmit: p.onSubmit, "data-testid": "create-form" }, p.children),
  "ui.form-layout": wrapChildren,
  "ui.form-actions": wrapChildren,
  "ui.alert": (p: StubProps) => createElement("div", { role: "alert" }, p.children),
  "ui.field-label": fieldLabelStub,
  "ui.input": (p: StubProps) =>
    createElement("input", {
      type: str(p.type) || "text",
      value: str(p.value),
      placeholder: str(p.placeholder),
      "data-testid": str(p["data-testid"]) || str(p.name),
      onChange: p.onChange,
    }),
  "ui.textarea": (p: StubProps) =>
    createElement("textarea", {
      value: str(p.value),
      onChange: p.onChange,
    }),
  "ui.button": buttonStub,
  "ui.choice-menu": (props) => choiceMenuStub(props as UiChoiceMenuProps),
  "ui.record-picker": (props) => recordPickerStub(props as UiRecordPickerProps),
};

const createSchemaReply = {
  type: "test-type",
  prerequisites: [],
  relations: [],
  schema: { keyEdge: { target: "software-system" }, fields: [] },
};

function createdOwner(input?: GraphRow) {
  const [write] = graphRow.array().parse(input?.writes);
  expect(write?.type).toBe("use-case");
  expect(write?.action).toBe("create");
  return graphRow.parse(write?.input).ownerId;
}

function makeContext(opts: {
  readonly withPicker: boolean;
  readonly invoke: (op: string, input: GraphRow) => Promise<GraphRow>;
}): UiComponentContext {
  return {
    instanceId: "create-owner",
    componentId: "page.object",
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
    signal: new AbortController().signal,
    operations: [
      {
        ...systemList,
        collection: { space: "architecture", label: "Software system", locales: {}, columns: [] },
      },
      systemSearch,
    ],
    invoke: (op, input) => opts.invoke(op, graphRow.parse(input ?? {})),
    component: (name) => (props: object) => STUB_MAP[name]?.(props) ?? createElement("div", null),
    hasReactComponent: (name: string) => (name === "ui.record-picker" ? opts.withPicker : name in STUB_MAP),
    props: {},
  };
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
      }),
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
  const calls: { op: string; input: GraphRow }[] = [];
  const systems = makeSystems(1);
  const ctx = makeContext({
    withPicker: true,
    invoke: (op, input) => {
      calls.push({ op, input });
      if (op === graphOperation.types.name) return Promise.resolve(createSchemaReply);
      if (op === systemList.name) return Promise.resolve({ items: systems, total: 1 });
      if (op === graphOperation.write.name) return Promise.resolve({ outcome: "committed" });
      return Promise.resolve({});
    },
  });
  const container = renderForm(ctx);
  await flush();

  const picker = container.querySelector('[data-testid="create-owner-select"]');
  expect(picker?.getAttribute("data-selected-id")).toBe("sys-1");

  await submitForm(container);
  const createCall = calls.find((c) => c.op === graphOperation.write.name);
  expect(createdOwner(createCall?.input)).toBe("sys-1");
});

test("multiple owners start unselected in choice-menu fallback and block submit", async () => {
  const calls: { op: string; input: GraphRow }[] = [];
  const systems = makeSystems(2);
  const ctx = makeContext({
    withPicker: false,
    invoke: (op, input) => {
      calls.push({ op, input });
      if (op === graphOperation.types.name) return Promise.resolve(createSchemaReply);
      if (op === systemList.name) return Promise.resolve({ items: systems, total: 2 });
      return Promise.resolve({});
    },
  });
  const container = renderForm(ctx);
  await flush();

  const choice = container.querySelector('[data-testid="create-owner-select"]');
  expect(choice?.getAttribute("data-value")).toBe("");
  expect(choice?.getAttribute("data-display")).not.toBe("System 1");

  await submitForm(container);
  expect(calls.some((c) => c.op === graphOperation.write.name)).toBe(false);
  expect(container.querySelector('[data-testid="field-error"]')?.textContent).toBeTruthy();
});

test("paginates past 200 owners and submits the 201st owner id", async () => {
  const calls: { op: string; input: GraphRow }[] = [];
  const systems = makeSystems(205);
  const ctx = makeContext({
    withPicker: true,
    invoke: (op, input) => {
      calls.push({ op, input });
      if (op === graphOperation.types.name) return Promise.resolve(createSchemaReply);
      if (op === systemList.name) {
        const offset = Number(input.offset ?? 0);
        const limit = Number(input.limit ?? 50);
        return Promise.resolve({ items: systems.slice(offset, offset + limit), total: systems.length });
      }
      if (op === graphOperation.write.name) return Promise.resolve({ outcome: "committed" });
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
  const createCall = calls.find((c) => c.op === graphOperation.write.name);
  expect(createdOwner(createCall?.input)).toBe("sys-201");
});

test("renders distinct empty and load-failure states", async () => {
  const emptyCtx = makeContext({
    withPicker: true,
    invoke: (op) => {
      if (op === graphOperation.types.name) return Promise.resolve(createSchemaReply);
      if (op === systemList.name) return Promise.resolve({ items: [], total: 0 });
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
      if (op === graphOperation.types.name) return Promise.resolve(createSchemaReply);
      if (op === systemList.name) return Promise.reject(new Error("boom"));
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

function deferPayload(payload: GraphRow, onDefer: (resolve: () => void) => void): Promise<GraphRow> {
  return new Promise((resolve) => {
    onDefer(() => {
      resolve(payload);
    });
  });
}

function deferredListResponse(
  input: GraphRow,
  systems: ReturnType<typeof makeSystems>,
  opToDefer: "page2" | "search",
  onDefer: (resolve: () => void) => void,
): Promise<GraphRow> {
  const offset = Number(input.offset ?? 0);
  const payload = { items: systems.slice(offset, offset + Number(input.limit ?? 50)), total: systems.length };
  return opToDefer === "page2" && offset > 0 ? deferPayload(payload, onDefer) : Promise.resolve(payload);
}

function deferredInvoke(
  calls: { op: string; input: GraphRow }[],
  systems: ReturnType<typeof makeSystems>,
  opToDefer: "page2" | "search",
  onDefer: (resolve: () => void) => void,
) {
  return (op: string, input: GraphRow): Promise<GraphRow> => {
    calls.push({ op, input });
    if (op === graphOperation.types.name) return Promise.resolve(createSchemaReply);
    if (op === graphOperation.write.name) return Promise.resolve({ outcome: "committed" });
    if (op === systemSearch.name && opToDefer === "search") {
      const [, second] = systems;
      expect(second).toBeDefined();
      return deferPayload({ items: second ? [second] : [], total: 1 }, onDefer);
    }
    if (op === systemList.name) return deferredListResponse(input, systems, opToDefer, onDefer);
    return Promise.resolve({});
  };
}

function deferredOwnerContext(
  calls: { op: string; input: GraphRow }[],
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
  const calls: { op: string; input: GraphRow }[] = [];
  const { ctx, resolve } = deferredOwnerContext(calls, makeSystems(60), "page2");
  const container = renderForm(ctx);
  await flush();

  expect(container.querySelector('[data-testid="picker-item-sys-1"]')).toBeTruthy();
  await clickAndWait(container, "picker-next");
  expectLoadingWithoutItem(container, "sys-1");
  expect(container.querySelector('[data-testid="picker-loading"]')).toBeTruthy();

  await submitForm(container);
  expect(calls.some((c) => c.op === graphOperation.write.name)).toBe(false);

  await resolve();
  await clickAndWait(container, "picker-item-sys-51");
  await submitForm(container);
  expect(createdOwner(calls.find((c) => c.op === graphOperation.write.name)?.input)).toBe("sys-51");
});

test("clears stale rows while deferred search request is in flight", async () => {
  const calls: { op: string; input: GraphRow }[] = [];
  const { ctx, resolve } = deferredOwnerContext(calls, makeSystems(2), "search");
  const container = renderForm(ctx);
  await flush();

  await clickAndWait(container, "picker-item-sys-1");
  await clickAndWait(container, "picker-trigger-search");
  expectLoadingWithoutItem(container, "sys-1");

  await resolve();
  await clickAndWait(container, "picker-item-sys-2");
  await submitForm(container);
  expect(createdOwner(calls.find((c) => c.op === graphOperation.write.name)?.input)).toBe("sys-2");
});
