import { expect, test } from "bun:test";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type {
  UiButtonProps,
  UiComponentContext,
  UiInputProps,
  UiReactComponentProps,
} from "../packages/contracts/ui/src/index.ts";
import CollectionActions from "../plugins/ui/collection-actions/src/browser.tsx";
import CollectionEntry from "../plugins/ui/collection-entry/src/browser.tsx";
import CollectionMessage from "../plugins/ui/collection-message/src/browser.tsx";
import CollectionTools from "../plugins/ui/collection-tools/src/browser.tsx";
import EntityRow from "../plugins/ui/entity-row/src/browser.tsx";
import RecordPicker from "../plugins/ui/record-picker/src/browser.tsx";
import { createCollectionActions } from "../plugins/ui/collection-actions/src/index.ts";
import { createCollectionEntry } from "../plugins/ui/collection-entry/src/index.ts";
import { createCollectionMessage } from "../plugins/ui/collection-message/src/index.ts";
import { createCollectionTools } from "../plugins/ui/collection-tools/src/index.ts";
import { createEntityRow } from "../plugins/ui/entity-row/src/index.ts";
import { createRecordPicker } from "../plugins/ui/record-picker/src/index.ts";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function Button(p: UiButtonProps) {
  const Tag = p.href ? "a" : "button";
  const attrs = {
    ...(p.href ? { href: p.href } : {}),
    ...(p["data-testid"] ? { "data-testid": p["data-testid"] } : {}),
    ...(p.disabled ? { disabled: true } : {}),
    ...(p.onClick ? { onClick: p.onClick } : {}),
  };
  return createElement(Tag, attrs, p.children as ReactNode);
}

function Input(p: UiInputProps) {
  return createElement("input", {
    value: p.value ?? "",
    ...(p["data-testid"] ? { "data-testid": p["data-testid"] } : {}),
    ...(p["aria-label"] ? { "aria-label": p["aria-label"] } : {}),
    onChange: (event: { target: { value: string } }) => p.onChange?.(event as never),
  });
}

function Badge(p: { children?: ReactNode }) {
  return createElement("span", { className: "ui-badge" }, p.children);
}

type Renderer = (p: Record<string, unknown>, context: UiComponentContext) => ReactNode;

const renderers: Record<string, Renderer> = {
  "ui.button": (p) => Button(p as unknown as UiButtonProps),
  "ui.input": (p) => Input(p as unknown as UiInputProps),
  "ui.badge": (p) => Badge(p as { children?: ReactNode }),
  "ui.icon": (p) => createElement("span", { "data-icon": p.name as string }),
  "ui.collection-actions": (p, context) => CollectionActions({ context, props: p } as never),
  "ui.collection-message": (p, context) => CollectionMessage({ context, props: p } as never),
  "ui.collection-entry": (p, context) => CollectionEntry({ context, props: p } as never),
  "ui.entity-row": (p, context) => EntityRow({ context, props: p } as never),
  "ui.collection-tools": (p, context) => CollectionTools({ context, props: p } as never),
};

function renderChild(id: string, child: unknown, context: UiComponentContext): ReactNode {
  const render = renderers[id];
  return render ? render(child as Record<string, unknown>, context) : null;
}

function renderWith(Component: (p: UiReactComponentProps<never>) => ReactNode, props: unknown, ids: string[]) {
  const context = {
    instanceId: "primitives",
    componentId: "ui.test",
    operations: [],
    invoke: () => Promise.resolve({}),
    signal: new AbortController().signal,
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
    hasReactComponent: (id: string) => ids.includes(id),
    component: (id: string) => (child: unknown) => renderChild(id, child, context),
  } as unknown as UiComponentContext;
  return renderToStaticMarkup(createElement(Component as never, { context, props } as never));
}

function pickerProps() {
  return {
    items: [
      { id: "a", label: "Alpha", description: "A row" },
      { id: "b", label: "Beta", selected: false },
    ],
    selectedId: "a",
    query: "al",
    onQueryChange: () => undefined,
    views: [
      { id: "all", label: "All" },
      { id: "mine", label: "Mine" },
    ],
    view: "all",
    onViewChange: () => undefined,
    onSelect: () => undefined,
    onOpen: () => undefined,
    total: 60,
    countLabel: "{{count}}",
    currentHref: "#record",
    currentLabel: "Current record",
    page: { offset: 0, limit: 50, total: 60, onPage: () => undefined },
    testId: "picker",
  };
}

test("new collection plugins publish component slots", () => {
  const cases = [
    [createCollectionTools, "ui.collection-tools"],
    [createCollectionActions, "ui.collection-actions"],
    [createCollectionMessage, "ui.collection-message"],
    [createEntityRow, "ui.entity-row"],
    [createCollectionEntry, "ui.collection-entry"],
    [createRecordPicker, "ui.record-picker"],
  ] as const;
  for (const [create, id] of cases) {
    let provided: unknown;
    void create().setup({
      provide: (_tok: unknown, val: unknown) => {
        provided = val;
      },
    } as never);
    expect(provided).toMatchObject({ slot: "component", componentId: id, framework: "react" });
  }
});

test("CollectionMessage renders count, filter/empty, and structured states", () => {
  const count = renderWith(CollectionMessage as never, { kind: "count", count: 3 }, []);
  expect(count).toContain("3");
  const filter = renderWith(CollectionMessage as never, { kind: "filter", text: "Nothing matches" }, []);
  expect(filter).toContain("Nothing matches");
  const structured = renderWith(
    CollectionMessage as never,
    { kind: "empty", title: "No fields", description: "Add one", testId: "fields-empty" },
    [],
  );
  expect(structured).toContain("No fields");
  expect(structured).toContain("Add one");
  expect(structured).toContain('data-testid="fields-empty"');
});

test("CollectionTools and Actions compose UI Kit primitives", () => {
  const html = renderWith(
    CollectionTools as never,
    {
      search: "abc",
      onSearch: () => undefined,
      searchLabel: "Search",
      searchTestId: "tools-search",
      filters: createElement("span", null, "status"),
      actions: createElement("button", null, "+"),
      message: createElement("span", null, "3 items"),
      testId: "catalog-tools",
    },
    ["ui.input"],
  );
  expect(html).toContain('data-testid="catalog-tools"');
  expect(html).toContain('data-testid="tools-search"');
  expect(html).toContain('aria-label="Search"');
  expect(html).toContain("status");
  expect(html).toContain("3 items");
  const actions = renderWith(
    CollectionActions as never,
    {
      actions: [
        { id: "one", label: "One", icon: "plus", onClick: () => undefined },
        { id: "two", label: "Two", href: "#two", variant: "outline" },
      ],
      align: "end",
      label: "Actions",
    },
    ["ui.button", "ui.icon"],
  );
  expect(actions).toContain('role="group"');
  expect(actions).toContain('aria-label="Actions"');
  expect(actions).toContain('data-testid="collection-actions"');
  expect(actions).toContain('href="#two"');
  expect(actions).toContain('data-icon="plus"');
});

test("EntityRow and CollectionEntry render row metadata and stage", () => {
  const row = renderWith(
    EntityRow as never,
    { label: "Alpha", description: "Desc", context: "Catalog", source: "core", meta: "3", selected: true },
    ["ui.button"],
  );
  expect(row).toContain("Alpha");
  expect(row).toContain("Desc");
  expect(row).toContain("Catalog");
  expect(row).toContain("core");
  expect(row).toContain('data-selected="true"');
  const entry = renderWith(
    CollectionEntry as never,
    { label: "Beta", stage: "draft", stageLabel: "Draft", selected: true, role: "option", onSelect: () => undefined },
    ["ui.entity-row", "ui.badge"],
  );
  expect(entry).toContain('role="option"');
  expect(entry).toContain('aria-selected="true"');
  expect(entry).toContain('data-stage="draft"');
  expect(entry).toContain("Beta");
  expect(entry).toContain("Draft");
});

test("RecordPicker renders views, search, list, pagination and current link", () => {
  const ids = [
    "ui.button",
    "ui.input",
    "ui.collection-tools",
    "ui.collection-actions",
    "ui.collection-message",
    "ui.collection-entry",
    "ui.entity-row",
    "ui.badge",
  ];
  const html = renderWith(RecordPicker as never, pickerProps(), ids);
  expect(html).toContain('data-testid="picker"');
  expect(html).toContain('data-testid="picker-search"');
  expect(html).toContain('data-testid="picker-list"');
  expect(html).toContain('id="picker-item-a"');
  expect(html).toContain('data-testid="picker-next"');
  expect(html).toContain('href="#record"');
  expect(html).toContain("Alpha");
  expect(html).toContain("All");
  expect(html).toContain("Mine");
});

test("RecordPicker renders loading and empty messages", () => {
  const loading = renderWith(RecordPicker as never, { items: [], loading: true, testId: "rp" }, [
    "ui.collection-message",
  ]);
  expect(loading).toContain('data-testid="rp-loading"');
  const empty = renderWith(RecordPicker as never, { items: [], query: "none", testId: "rp" }, [
    "ui.collection-message",
  ]);
  expect(empty).toContain('data-testid="rp-empty"');
});
