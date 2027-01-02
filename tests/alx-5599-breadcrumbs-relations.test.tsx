import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { expect, test } from "bun:test";
import { act, createElement, type ReactElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import type {
  UiBreadcrumbProps,
  UiComponentContext,
  UiObjectBinding,
  UiObjectModel,
  UiRecordHeaderProps,
} from "../packages/contracts/ui/src/index.ts";
import { AroundRelations } from "../plugins/page/object/src/around.tsx";
import { TitleRegion } from "../plugins/page/object/src/regions.tsx";
import Breadcrumb from "../plugins/ui/breadcrumb/src/browser.tsx";
import RecordHeader from "../plugins/ui/record-header/src/browser.tsx";
import RelationsView from "../plugins/ui/relations/src/browser.tsx";

const asStr = (value: ReactNode, fallback = ""): string => (typeof value === "string" ? value : fallback);

const defaultPages: UiComponentContext["pages"] = [
  {
    pageId: "catalog",
    href: "#catalog",
    page: {
      id: "catalog",
      route: { prefix: "catalog" },
      nodes: [
        {
          instanceId: "catalog-node",
          componentId: "page.catalog",
          props: {
            catalog: {
              areas: [{ id: "data", sections: { storage: ["database.list", "table.list"] } }],
            },
          },
        },
      ],
    },
  },
];

type StubProps = {
  href?: string;
  title?: ReactNode;
  variant?: string;
  children?: ReactNode;
  breadcrumbs?: ReactNode;
  actions?: ReactNode;
  items?: readonly { label: string }[];
  content?: ReactNode;
};
type Stubs = Record<string, (props: StubProps) => ReactElement | null>;

function makeContext(
  components: Stubs,
  operations: UiComponentContext["operations"] = [],
  pages: UiComponentContext["pages"] = defaultPages,
): UiComponentContext {
  return {
    instanceId: "alx-5599",
    componentId: "test",
    operations,
    signal: new AbortController().signal,
    invoke: () => Promise.resolve({}),
    ...(pages ? { pages } : {}),
    hasReactComponent: (id: string) => Object.hasOwn(components, id),
    component: (id: string) => {
      const component = components[id];
      if (!component) throw new Error(`missing stub ${id}`);
      return (props: object) => component(props as StubProps);
    },
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
  };
}

function headerComponents(): Stubs {
  return {
    "ui.button": (p) =>
      p.href
        ? createElement("a", { href: asStr(p.href) }, p.children)
        : createElement("button", { type: "button" }, p.children),
    "ui.breadcrumb": (p) => createElement(Breadcrumb, { context: baseHeaderCtx, props: p as UiBreadcrumbProps }),
    "ui.page-header": (p) =>
      createElement(
        "header",
        { "data-variant": asStr(p.variant) },
        p.breadcrumbs,
        createElement("h1", null, asStr(p.title)),
        p.actions,
      ),
    "ui.record-header": (p) => createElement(RecordHeader, { context: baseHeaderCtx, props: p as UiRecordHeaderProps }),
    "ui.icon": () => createElement("span"),
    "ui.badge": (p) => createElement("span", null, p.children),
  };
}

const baseHeaderCtx: UiComponentContext = makeContext({
  "ui.button": (p) =>
    p.href
      ? createElement("a", { href: asStr(p.href) }, p.children)
      : createElement("button", { type: "button" }, p.children),
  "ui.breadcrumb": (p) => createElement(Breadcrumb, { context: baseHeaderCtx, props: p as UiBreadcrumbProps }),
  "ui.page-header": (p) =>
    createElement(
      "header",
      { "data-variant": asStr(p.variant) },
      p.breadcrumbs,
      createElement("h1", null, asStr(p.title)),
      p.actions,
    ),
});

const tableModel: UiObjectModel = {
  ref: { entityKind: "code.table", id: "table-auth-oauth-codes" },
  owner: "table",
  revision: 1,
  schema: {
    entityType: "table",
    kind: "code.table",
    titleField: "name",
    fieldRules: {},
    bodyFields: [],
    acceptsBlocks: false,
  },
  title: "auth_oauth_codes",
  properties: {},
  body: [],
  relations: [],
};

const tableBinding: UiObjectBinding = {
  owner: "table",
  listOperation: "table.list",
  entityKind: "code.table",
  schemaOperation: "table.schema",
  detail: { operation: "table.get", inputField: "id", idField: "id" },
  canUpdate: false,
  collection: { space: "Entities", label: "Таблицы", columns: ["name"], locales: { en: {}, ru: {} } },
};

test("TitleRegion links back to the collection records list via ui.record-header", () => {
  const ctx = makeContext(headerComponents());
  const queryHrefs = new Map([["table.list", "#object/query/tables"]]);
  const html = renderToStaticMarkup(
    createElement(TitleRegion, { context: ctx, model: tableModel, binding: tableBinding, queryHrefs }),
  );
  expect(html).toContain('href="#object/query/tables"');
  expect(html).not.toContain("type=table.list");
  expect(html).toContain(">Back to list</a>");
  expect(html).toContain("auth_oauth_codes");
});

function queryListContext(): UiComponentContext {
  const queryList: UiComponentContext["operations"][number] = {
    name: "query.list",
    owner: "query",
    description: "List queries",
    entityKind: "query",
    objectRole: "rows",
    collection: {
      space: "System",
      label: "Запросы",
      columns: ["title"],
      idPrefix: "q-",
      locales: { en: {}, ru: {} },
      schemaOperation: "query.schema",
      detail: { operation: "query.get", inputField: "id", idField: "id" },
    },
  };
  const base = makeContext(headerComponents(), [
    queryList,
    { name: "query.get", owner: "query", description: "Get query", entityKind: "query" },
    { name: "query.schema", owner: "query", description: "Query schema", entityKind: "query" },
  ]);
  return {
    ...base,
    objectRouteAvailable: true,
    invoke: (op: string) =>
      op === queryList.name
        ? Promise.resolve({ items: [{ id: "tables", sourceOperation: "table.list" }] })
        : Promise.resolve({}),
  };
}

test("TitleRegion loads collection list href via loadQueryHrefs when no dedicated pageId is declared", async () => {
  if (typeof document === "undefined") GlobalRegistrator.register();
  const ctx = queryListContext();
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => {
      root.render(createElement(TitleRegion, { context: ctx, model: tableModel, binding: tableBinding }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const link = host.querySelector("header a");
    expect(link?.textContent).toBe("Back to list");
    expect(link?.getAttribute("href")).toBe("#object/query/tables");
    expect(host.innerHTML).not.toContain("type=table.list");
    expect(host.innerHTML).not.toContain("К списку");
  } finally {
    act(() => {
      root.unmount();
    });
    host.remove();
  }
});

test("TitleRegion links back to the dedicated collection page when declared in catalog", () => {
  const ctx = makeContext(
    headerComponents(),
    [],
    [
      { pageId: "tables", href: "#page/tables", page: { id: "tables", route: { prefix: "page" }, nodes: [] } },
      {
        pageId: "catalog",
        href: "#catalog",
        page: {
          id: "catalog",
          route: { prefix: "catalog" },
          nodes: [
            {
              instanceId: "catalog-node",
              componentId: "page.catalog",
              props: {
                catalog: {
                  collections: { "table.list": { navigation: { pageId: "tables" } } },
                  areas: [{ id: "data", sections: { storage: ["table.list"] } }],
                },
              },
            },
          ],
        },
      },
    ],
  );
  const html = renderToStaticMarkup(
    createElement(TitleRegion, { context: ctx, model: tableModel, binding: tableBinding }),
  );
  expect(html).toContain('href="#page/tables"');
  expect(html).toContain(">Back to list</a>");
});

test("TitleRegion fallback also provides a single back link", () => {
  const stubs = headerComponents();
  delete stubs["ui.record-header"];
  const ctx = makeContext(stubs);
  const queryHrefs = new Map([["table.list", "#object/query/tables"]]);
  const html = renderToStaticMarkup(
    createElement(TitleRegion, { context: ctx, model: tableModel, binding: tableBinding, queryHrefs }),
  );
  expect(html.match(/Back to list/g)).toHaveLength(1);
  expect(html).toContain('href="#object/query/tables"');
});

const relationOps: UiComponentContext["operations"] = [
  {
    name: "database.list",
    owner: "database",
    description: "List databases",
    entityKind: "code.database",
    collection: {
      space: "Entities",
      label: "Базы данных",
      columns: ["name"],
      idPrefix: "db-",
      locales: {
        en: { "rel-contains:inverse": "Part of", "rel-code.table-database:forward": "Database" },
        ru: { "rel-contains:inverse": "Входит в", "rel-code.table-database:forward": "База данных" },
      },
    },
  },
  {
    name: "symbol.list",
    owner: "symbol",
    description: "List symbols",
    entityKind: "code.symbol",
    collection: {
      space: "Entities",
      label: "Символы",
      columns: ["name"],
      idPrefix: "sym-",
      locales: {
        en: { "rel-code.reads-table:inverse": "Read by" },
        ru: { "rel-code.reads-table:inverse": "Читает таблицу" },
      },
    },
  },
];

function relationComponents(): Stubs {
  return {
    "ui.page-header": (p) => createElement("h2", { "data-section-title": asStr(p.title) }, asStr(p.title)),
    "ui.badge": (p) => createElement("span", { "data-badge": "1" }, p.children),
    "ui.button": (p) => createElement("a", { href: asStr(p.href) }, p.children),
    "ui.card": (p) => {
      const items = p.items ?? [];
      return createElement(
        "section",
        { "data-card-title": asStr(p.title) },
        createElement("h3", null, asStr(p.title)),
        ...(items.length
          ? items.map((it, idx) => createElement("span", { key: idx, "data-item": it.label }, it.label))
          : [p.content]),
      );
    },
  };
}

test("AroundRelations deduplicates parent target present in both context and backlinks", () => {
  const ctx = makeContext(relationComponents(), relationOps);
  const model: UiObjectModel = {
    ...tableModel,
    relations: [
      {
        direction: "out",
        key: "code.table-database",
        target: { entityKind: "code.database", id: "db-madarch" },
        label: "madarch",
      },
      {
        direction: "in",
        key: "contains",
        target: { entityKind: "code.database", id: "db-madarch" },
        label: "madarch",
      },
    ],
  };
  const html = renderToStaticMarkup(createElement(AroundRelations, { context: ctx, model, queryHrefs: new Map() }));
  expect(html.match(/madarch/g)?.length).toBe(2); // once in href, once in link text
  expect(html).toContain('data-section-title="Context"');
  expect(html).not.toContain('data-section-title="Backlinks"');
});

test("AroundRelations preserves distinct backlinks while hiding only duplicated parent", () => {
  const ctx = makeContext(relationComponents(), relationOps);
  const model: UiObjectModel = {
    ...tableModel,
    relations: [
      {
        direction: "out",
        key: "code.table-database",
        target: { entityKind: "code.database", id: "db-madarch" },
        label: "madarch",
      },
      {
        direction: "in",
        key: "contains",
        target: { entityKind: "code.database", id: "db-madarch" },
        label: "madarch",
      },
      {
        direction: "in",
        key: "code.reads-table",
        target: { entityKind: "code.symbol", id: "sym-load" },
        label: "loadOAuthCode",
      },
    ],
  };
  const html = renderToStaticMarkup(createElement(AroundRelations, { context: ctx, model, queryHrefs: new Map() }));
  expect(html.match(/madarch/g)?.length).toBe(2); // once in href, once in link text
  expect(html).toContain("loadOAuthCode");
  expect(html).toContain('data-section-title="Backlinks"');
});

const dupEdgeFixture = {
  id: "e-in-dup",
  relationType: "contains",
  targetId: "db-madarch",
  targetTitle: "madarch",
  targetHref: "#object/code.database/db-madarch",
  targetOwner: "database",
};

const outEdgeFixture = {
  id: "e-out",
  relationType: "code.table-database",
  targetId: "db-madarch",
  targetTitle: "madarch",
  targetHref: "#object/code.database/db-madarch",
  targetOwner: "database",
};

const keepEdgeFixture = {
  id: "e-in-keep",
  relationType: "code.reads-table",
  targetId: "sym-load",
  targetTitle: "loadOAuthCode",
  targetHref: "#object/code.symbol/sym-load",
  targetOwner: "symbol",
};

test("RelationsView preserves distinct outgoing and incoming edges to the same neighbor for editing", () => {
  const ctx = makeContext(relationComponents(), relationOps);
  const html = renderToStaticMarkup(
    createElement(RelationsView, {
      context: ctx,
      props: {
        owner: "table",
        hideEmpty: true,
        canUnlink: true,
        unlinkLabel: "Удалить",
        outgoingEdges: [outEdgeFixture],
        incomingEdges: [dupEdgeFixture, keepEdgeFixture],
      },
    }),
  );
  expect(html.match(/madarch/g)?.length).toBe(4); // both outgoing and incoming edges remain visible
  expect(html).toContain("loadOAuthCode");
});

test("RelationsView deduplicates incoming references already present in outgoing references", () => {
  const ctx = makeContext(relationComponents(), relationOps);
  const html = renderToStaticMarkup(
    createElement(RelationsView, {
      context: ctx,
      props: {
        outgoing: [{ id: "db-madarch", collection: "database.list", label: "madarch" }],
        incoming: [
          { id: "db-madarch", collection: "database.list", label: "madarch" },
          { id: "db-madarch", collection: "service.list", label: "madarch-svc" },
          { id: "sym-load", label: "loadOAuthCode" },
        ],
      },
    }),
  );
  expect(html.match(/data-item="madarch"/g)?.length).toBe(1);
  expect(html).toContain("madarch-svc");
  expect(html).toContain("loadOAuthCode");
});
