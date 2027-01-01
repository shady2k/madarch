import "./dom.ts";
import { graphOperation } from "../packages/contracts/graph/src/operations.ts";
import { entityTestOperations } from "../test-support/entity-test-operations.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import type {
  UiActiveTab,
  UiComponentContext,
  UiObjectModel,
  UiReactComponent,
} from "../packages/contracts/ui/src/index.ts";
import { mountReactComponent } from "../plugins/interface/web/src/react-mount.tsx";
import { createComponentLookup } from "../plugins/interface/web/src/react-registry.tsx";
import Alert from "../plugins/ui/alert/src/browser.tsx";
import Badge from "../plugins/ui/badge/src/browser.tsx";
import Button from "../plugins/ui/button/src/browser.tsx";
import Card from "../plugins/ui/card/src/browser.tsx";
import CollectionProjection from "../plugins/ui/collection-projection/src/browser.tsx";
import CollectionView from "../plugins/ui/collection-view/src/browser.tsx";
import DiagramFrame from "../plugins/ui/diagram-frame/src/browser.tsx";
import Disclosure from "../plugins/ui/disclosure/src/browser.tsx";
import Icon from "../plugins/ui/icon/src/browser.tsx";
import Input from "../plugins/ui/input/src/browser.tsx";
import PageHeader from "../plugins/ui/page-header/src/browser.tsx";
import Search from "../plugins/ui/search/src/browser.tsx";
import Sheet from "../plugins/ui/sheet/src/browser.tsx";
import TableView from "../plugins/ui/table/src/browser.tsx";
import Tabs from "../plugins/ui/tabs/src/browser.tsx";
import { OpenPageTabs } from "../plugins/ui/shell/src/page-tabs.tsx";
import { groupEdgesByType } from "../plugins/ui/relations/src/edge-card.tsx";
import { AroundRelations } from "../plugins/page/object/src/around.tsx";
import Home from "../plugins/page/home/src/browser.tsx";
import { PRODUCT_MANAGEMENT_PRESET } from "../plugins/preset/product-management/src/index.ts";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const lookup = createComponentLookup(
  new Map<string, { render: UiReactComponent; framework: "react" }>([
    ["ui.alert", { render: Alert as UiReactComponent, framework: "react" }],
    ["ui.badge", { render: Badge as UiReactComponent, framework: "react" }],
    ["ui.button", { render: Button as UiReactComponent, framework: "react" }],
    ["ui.card", { render: Card as UiReactComponent, framework: "react" }],
    ["ui.collection-projection", { render: CollectionProjection as UiReactComponent, framework: "react" }],
    ["ui.collection-view", { render: CollectionView as UiReactComponent, framework: "react" }],
    ["ui.diagram-frame", { render: DiagramFrame as UiReactComponent, framework: "react" }],
    ["ui.disclosure", { render: Disclosure as UiReactComponent, framework: "react" }],
    ["ui.icon", { render: Icon as UiReactComponent, framework: "react" }],
    ["ui.input", { render: Input as UiReactComponent, framework: "react" }],
    ["ui.page-header", { render: PageHeader as UiReactComponent, framework: "react" }],
    ["ui.search", { render: Search as UiReactComponent, framework: "react" }],
    ["ui.sheet", { render: Sheet as UiReactComponent, framework: "react" }],
    ["ui.table", { render: TableView as UiReactComponent, framework: "react" }],
    ["ui.tabs", { render: Tabs as UiReactComponent, framework: "react" }],
  ]),
);

const REACT_SET = new Set([
  "ui.alert",
  "ui.badge",
  "ui.button",
  "ui.card",
  "ui.disclosure",
  "ui.diagram-frame",
  "ui.page-header",
]);

function makeCtx(overrides: Partial<UiComponentContext> = {}): UiComponentContext {
  return {
    instanceId: "alx-5741",
    componentId: "test",
    operations: [],
    invoke: () => Promise.resolve({ items: [] }),
    signal: new AbortController().signal,
    component: lookup,
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
    hasReactComponent: (id: string) => REACT_SET.has(id),
    ...overrides,
  };
}

async function mountInBody<P extends object>(Component: UiReactComponent<P>, ctx: UiComponentContext) {
  let el: HTMLElement | undefined;
  await SharedReact.act(async () => {
    el = mountReactComponent(Component, ctx);
    document.body.append(el);
    await new Promise((r) => setTimeout(r, 20));
  });
  assert.ok(el);
  return el;
}

const SEARCH_OPS: UiComponentContext["operations"] = [
  {
    name: "module.list",
    owner: "module",
    description: "Modules",
    entityKind: "code.module",
    collection: { space: "Code", label: "Modules", columns: ["name"] },
  },
];

async function assertSearchDismisses(el: HTMLElement, input: HTMLInputElement) {
  await SharedReact.act(() => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  });
  assert.equal(el.querySelector(".shell-search-results"), null, "Escape should close results dropdown");
  await SharedReact.act(() => {
    input.focus();
  });
  assert.ok(el.querySelector(".shell-search-results"), "focusing input with non-empty query reopens results");
  await SharedReact.act(() => {
    document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  });
  assert.equal(el.querySelector(".shell-search-results"), null, "outside pointerdown should close results dropdown");
  await SharedReact.act(() => {
    input.blur();
    input.focus();
  });
  assert.ok(el.querySelector(".shell-search-results"), "refocusing reopens results before navigation");
  await SharedReact.act(() => {
    window.dispatchEvent(new Event("hashchange"));
  });
  assert.equal(el.querySelector(".shell-search-results"), null, "hashchange should close results dropdown");
  assert.equal(input.value, "", "hashchange should clear search query");
}

const dataQuery = entityTestOperations("data-query");

void test("ui.search closes results on navigation (hashchange), Escape, and outside pointerdown", async () => {
  let navigated = 0;
  const ctx = makeCtx({
    operations: SEARCH_OPS,
    invoke: () => Promise.resolve({ items: [{ id: "mod-1", name: "Operations" }] }),
  });
  const el = await mountInBody(Search, {
    ...ctx,
    props: { query: "Oper", shellSearch: true, onNavigate: () => (navigated += 1) },
  });
  try {
    assert.ok(el.querySelector(".shell-search-results"), "results dropdown should be open initially");
    const input = el.querySelector<HTMLInputElement>("input");
    assert.ok(input);
    await assertSearchDismisses(el, input);
    assert.ok(navigated >= 3);
  } finally {
    el.remove();
  }
});

async function renderQueryTab(operations: UiComponentContext["operations"], queryId: string) {
  const activeTab: UiActiveTab = {
    key: `1:object:view.query:${queryId}`,
    target: { kind: "object", ref: { entityKind: "view.query", id: queryId } },
    href: `#object/view.query/${queryId}`,
    title: queryId,
  };
  const ctx = makeCtx({ discoveryCurrent: true, operations });
  return mountInBody(
    ({ context }) =>
      createElement(OpenPageTabs, {
        context,
        route: ["object", "view.query", queryId],
        activeTab,
        pageTitles: {},
      }),
    ctx,
  );
}

void test("OpenPageTabs never flashes raw technical IDs (data-query-hex) while loading", async () => {
  const queryId = "data-query-7f35e62c9a1b4d8e";
  const withCol = await renderQueryTab(
    [
      {
        name: "data-query.list",
        owner: "data-query",
        description: "Queries",
        entityKind: "view.query",
        collection: { space: "System", label: "Queries", columns: ["title"] },
      },
    ],
    queryId,
  );
  const noCol = await renderQueryTab([], queryId);
  try {
    assert.equal(withCol.textContent.includes(queryId), false);
    assert.ok(withCol.textContent.includes("Queries"));
    assert.equal(noCol.textContent.includes(queryId), false);
    assert.ok(noCol.textContent.includes("Loading"));
  } finally {
    withCol.remove();
    noCol.remove();
  }
});

function makeModuleModel(): UiObjectModel {
  return {
    ref: { entityKind: "code.module", id: "mod-ops" },
    owner: "module",
    title: "@madarch/plugin-operations",
    revision: 1,
    properties: {},
    schema: {
      entityType: "module",
      kind: "code.module",
      titleField: "name",
      fieldRules: {},
      bodyFields: [],
      acceptsBlocks: false,
    },
    body: [],
    relations: [
      {
        direction: "out",
        key: "contains",
        target: { entityKind: "code.directory", id: "dir-ops" },
        label: "plugins/platform/operations",
      },
      {
        direction: "out",
        key: "contains",
        target: { entityKind: "code.directory", id: "dir-ops" },
        label: "plugins/platform/operations",
      },
      {
        direction: "out",
        key: "code.module-folder",
        target: { entityKind: "code.directory", id: "dir-ops" },
        label: "plugins/platform/operations",
      },
    ],
  };
}

const AROUND_CTX_OVERRIDES: Partial<UiComponentContext> = {
  operations: [
    {
      name: "directory.list",
      owner: "directory",
      description: "Directories",
      entityKind: "code.directory",
      collection: { space: "Code", label: "Directories", columns: ["path"] },
    },
  ],
  props: {
    presentation: {
      version: "1.0.0",
      namespace: "entity.module",
      locales: {
        en: {
          "rel-contains:forward": "Contains",
          "rel-code.module-folder:forward": "Module folder",
        },
      },
    },
  },
};

void test("AroundRelations disambiguates duplicate collection labels with relation title and deduplicates edges", async () => {
  const ctx = makeCtx(AROUND_CTX_OVERRIDES);
  const el = await mountInBody(
    ({ context }) => createElement(AroundRelations, { context, model: makeModuleModel() }),
    ctx,
  );
  try {
    const groups = [...el.querySelectorAll("[data-around-group]")];
    assert.equal(groups.length, 2);
    const labels = groups.map((g) => g.textContent.trim());
    assert.notEqual(labels[0], labels[1], "duplicate target collection groups must have distinct labels");
    assert.ok(
      labels.some((l) => l.includes("Contains")),
      `expected Contains in ${JSON.stringify(labels)}`,
    );
    assert.ok(
      labels.some((l) => l.includes("Module folder")),
      `expected Module folder in ${JSON.stringify(labels)}`,
    );
    assert.equal(
      el.querySelector('[data-around-group="out:contains:code.directory"]')?.getAttribute("data-around-count"),
      "1",
    );
  } finally {
    el.remove();
  }
});

void test("groupEdgesByType preserves distinct edge IDs for editable unlink lists", () => {
  const groups = groupEdgesByType([
    { id: "e1", relationType: "contains", targetId: "dir-1" },
    { id: "e2", relationType: "contains", targetId: "dir-1" },
    { id: "e3", relationType: "contains", targetId: "dir-1", note: "Primary" },
  ]);
  assert.equal(groups.length, 1);
  assert.deepEqual(
    groups[0]?.edges.map((e) => e.id),
    ["e1", "e2", "e3"],
  );
});

const HOME_WORK_OPS: UiComponentContext["operations"] = [
  { name: "graph.counts", owner: "graph", description: "Counts" },
  {
    name: "data-query.list",
    owner: "data-query",
    description: "Queries",
    entityKind: "view.query",
    objectRole: "rows",
    collection: { space: "System", label: "Queries", columns: ["title"] },
  },
  {
    name: "task.list",
    owner: "task",
    description: "Tasks",
    entityKind: "work.task",
    collection: { space: "Work", label: "Tasks", columns: ["title"] },
  },
];

void test("HomeView Work tab updates main header and links directly to configured work query when empty", async () => {
  const prev = location.hash;
  location.hash = "#page/home?tab=work";
  const ctx = makeCtx({
    operations: HOME_WORK_OPS,
    pages: [{ pageId: "catalog", href: "#catalog", page: { id: "catalog", title: "Catalog", nodes: [] } }],
    invoke: (name) => {
      if (name === graphOperation.counts.name) return Promise.resolve({ "task.list": 0 });
      if (name === dataQuery.list.name) {
        return Promise.resolve({ items: [{ id: "q-tasks", sourceOperation: "task.list" }] });
      }
      return Promise.resolve({ items: [] });
    },
  });
  const el = await mountInBody(Home, { ...ctx, props: PRODUCT_MANAGEMENT_PRESET.views.home });
  try {
    assert.equal(el.querySelector("h1")?.textContent.trim(), "Work");
    assert.ok(el.textContent.includes("Create your first task"));
    const link = el.querySelector<HTMLAnchorElement>('[role="tabpanel"] a[href="#object/view.query/q-tasks"]');
    assert.ok(link, "empty Work tab should link directly to the configured tasks query view");
    assert.equal(link.textContent.trim(), "Tasks");
  } finally {
    el.remove();
    location.hash = prev;
  }
});
