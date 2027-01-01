import { expect, test } from "bun:test";
import { createElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type {
  UiButtonProps,
  UiComponentContext,
  UiInputProps,
  UiReactComponentProps,
} from "../packages/contracts/ui/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { fixtureComponent, inspectFixtureUi } from "../test-support/ui-fixture-component.ts";
import CollectionActions from "../plugins/ui/collection-actions/src/browser.tsx";
import CollectionEntry from "../plugins/ui/collection-entry/src/browser.tsx";
import CollectionMessage from "../plugins/ui/collection-message/src/browser.tsx";
import CollectionTools from "../plugins/ui/collection-tools/src/browser.tsx";
import EntityRow from "../plugins/ui/entity-row/src/browser.tsx";
import RecordPicker from "../plugins/ui/record-picker/src/browser.tsx";
import { createCollectionActions, collectionActionsUi } from "../plugins/ui/collection-actions/src/index.ts";
import { createCollectionEntry, collectionEntryUi } from "../plugins/ui/collection-entry/src/index.ts";
import { createCollectionMessage, collectionMessageUi } from "../plugins/ui/collection-message/src/index.ts";
import { createCollectionTools, collectionToolsUi } from "../plugins/ui/collection-tools/src/index.ts";
import { createEntityRow, entityRowUi } from "../plugins/ui/entity-row/src/index.ts";
import { createRecordPicker, recordPickerUi } from "../plugins/ui/record-picker/src/index.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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
    onChange: p.onChange,
  });
}

function Badge(p: { children?: ReactNode }) {
  return createElement("span", { className: "ui-badge" }, p.children);
}

type Renderer = (props: object, context: UiComponentContext) => ReactElement | null;

const renderers: Readonly<Record<string, Renderer>> = {
  "ui.button": (props) => Button(props as UiButtonProps),
  "ui.input": (props) => Input(props as UiInputProps),
  "ui.badge": Badge,
  "ui.icon": (props) => createElement("span", { "data-icon": (props as { name: string }).name }),
  "ui.collection-actions": fixtureComponent(CollectionActions),
  "ui.collection-message": fixtureComponent(CollectionMessage),
  "ui.collection-entry": fixtureComponent(CollectionEntry),
  "ui.entity-row": fixtureComponent(EntityRow),
  "ui.collection-tools": fixtureComponent(CollectionTools),
};

function renderWith<P extends object>(
  Component: (args: UiReactComponentProps<P>) => ReactElement | null,
  props: NoInfer<P>,
  ids: string[],
) {
  const context: UiComponentContext = {
    instanceId: "primitives",
    componentId: "ui.test",
    operations: [],
    invoke: () => Promise.resolve({}),
    signal: new AbortController().signal,
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
    hasReactComponent: (id) => ids.includes(id),
    component: (id) => (child: object) => renderers[id]?.(child, context) ?? null,
  };
  return renderToStaticMarkup(createElement(Component, { context, props }));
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

test("new collection plugins publish component slots", async () => {
  const cases = [
    [createCollectionTools, collectionToolsUi],
    [createCollectionActions, collectionActionsUi],
    [createCollectionMessage, collectionMessageUi],
    [createEntityRow, entityRowUi],
    [createCollectionEntry, collectionEntryUi],
    [createRecordPicker, recordPickerUi],
  ] as const;
  const grants = Object.fromEntries(
    cases.map(([, token]) => [
      token.name,
      { provide: [{ ...token, extensions: [{ slot: "component" as const, id: token.name }] }] },
    ]),
  );
  const kernel = createKernel({
    plugins: cases.map(([create]) => create()),
    grants,
    inspectExtensions: inspectFixtureUi,
  });
  await kernel.start();
  try {
    for (const [, token] of cases) {
      const module = await kernel.use(token, (value) => value);
      expect(module).toMatchObject({ slot: "component", componentId: token.name, framework: "react" });
    }
  } finally {
    await kernel.stop();
  }
});

test("CollectionMessage renders count, filter/empty, and structured states", () => {
  const count = renderWith(CollectionMessage, { kind: "count", count: 3 }, []);
  expect(count).toContain("3");
  const filter = renderWith(CollectionMessage, { kind: "filter", text: "Nothing matches" }, []);
  expect(filter).toContain("Nothing matches");
  const structured = renderWith(
    CollectionMessage,
    { kind: "empty", title: "No fields", description: "Add one", testId: "fields-empty" },
    [],
  );
  expect(structured).toContain("No fields");
  expect(structured).toContain("Add one");
  expect(structured).toContain('data-testid="fields-empty"');
});

test("CollectionTools and Actions compose UI Kit primitives", () => {
  const html = renderWith(
    CollectionTools,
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
    CollectionActions,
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
    EntityRow,
    { label: "Alpha", description: "Desc", context: "Catalog", source: "core", meta: "3", selected: true },
    ["ui.button"],
  );
  expect(row).toContain("Alpha");
  expect(row).toContain("Desc");
  expect(row).toContain("Catalog");
  expect(row).toContain("core");
  expect(row).toContain('data-selected="true"');
  const entry = renderWith(
    CollectionEntry,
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
  const html = renderWith(RecordPicker, pickerProps(), ids);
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
  const loading = renderWith(RecordPicker, { items: [], loading: true, testId: "rp" }, ["ui.collection-message"]);
  expect(loading).toContain('data-testid="rp-loading"');
  const empty = renderWith(RecordPicker, { items: [], query: "none", testId: "rp" }, ["ui.collection-message"]);
  expect(empty).toContain('data-testid="rp-empty"');
});
