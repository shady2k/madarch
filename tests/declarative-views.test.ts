import { graphRow, type GraphRow } from "../packages/contracts/graph/src/index.ts";
import PageLoading from "../plugins/ui/page-loading/src/browser.tsx";
import "./dom.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { UiComponentContext, UiReactComponent } from "../packages/contracts/ui/src/index.ts";
import { mountReactComponent } from "../plugins/interface/web/src/react-mount.tsx";
import { createComponentLookup } from "../plugins/interface/web/src/react-registry.tsx";
import { PRODUCT_MANAGEMENT_PRESET } from "../plugins/preset/product-management/src/index.ts";
import Badge from "../plugins/ui/badge/src/browser.tsx";
import Card from "../plugins/ui/card/src/browser.tsx";
import Icon from "../plugins/ui/icon/src/browser.tsx";
import Input from "../plugins/ui/input/src/browser.tsx";
import PageHeader from "../plugins/ui/page-header/src/browser.tsx";
import Search from "../plugins/ui/search/src/browser.tsx";
import { searchProps } from "../plugins/ui/shell/src/search-props.ts";
import Tabs from "../plugins/ui/tabs/src/browser.tsx";
import Home from "../plugins/page/home/src/browser.tsx";
import { resolveRelatedLinks } from "../plugins/ui/relations/src/resolve-links.ts";
import Sources from "../plugins/page/sources/src/browser.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const lookup = createComponentLookup(
  new Map<string, { render: UiReactComponent; framework: "react" }>([
    ["ui.badge", { render: Badge as UiReactComponent, framework: "react" }],
    ["ui.card", { render: Card as UiReactComponent, framework: "react" }],
    ["ui.icon", { render: Icon as UiReactComponent, framework: "react" }],
    ["ui.input", { render: Input as UiReactComponent, framework: "react" }],
    ["ui.page-header", { render: PageHeader as UiReactComponent, framework: "react" }],
    ["ui.page-loading", { render: PageLoading as UiReactComponent, framework: "react" }],
    ["ui.tabs", { render: Tabs as UiReactComponent, framework: "react" }],
  ]),
);

const makeCtx = (
  operations: UiComponentContext["operations"],
  invoke: UiComponentContext["invoke"],
  props?: GraphRow,
): UiComponentContext => ({
  instanceId: "decl",
  componentId: "test",
  operations,
  invoke,
  signal: new AbortController().signal,
  component: lookup,
  renderBlock: () => document.createElement("div"),
  renderComponent: () => Promise.resolve(document.createElement("div")),
  ...(props ? { props } : {}),
});

async function mount(comp: UiReactComponent, ctx: UiComponentContext, props?: object) {
  let el: HTMLElement | undefined;
  await SharedReact.act(async () => {
    const Wrapped: UiReactComponent = ({ context }) => SharedReact.createElement(comp, { context, props });
    el = mountReactComponent(Wrapped, ctx);
    await new Promise((r) => setTimeout(r, 20));
  });
  assert.ok(el);
  return el;
}

const detailOp = (prefix: string, idPrefix: string) => ({
  name: `${prefix}.list`,
  owner: prefix,
  description: prefix,
  collection: {
    space: "S",
    label: prefix,
    idPrefix,
    columns: ["name"],
    detail: { operation: `${prefix}.get`, inputField: "id", idField: "id", entityField: "entity" },
  },
});

void test("resolveRelatedLinks uses declared collection.idPrefix including synthetic and longest match", async () => {
  const widget = detailOp("widget", "zz-");
  const beta = detailOp("beta", "a-b-");
  const ops = [detailOp("alpha", "a-"), widget, beta];
  const details = new Map([
    [widget.collection.detail.operation, "zz-1"],
    [beta.collection.detail.operation, "a-b-2"],
  ]);
  const calls: string[] = [];
  const ctx = makeCtx(ops, (op, input) => {
    calls.push(op);
    const value = graphRow.parse(input).id;
    const id = typeof value === "string" ? value : "";
    const match = details.get(op) === id;
    return Promise.resolve(match ? { entity: { id, name: `Hit ${id}` } } : null);
  });
  const links = await resolveRelatedLinks(ctx, ["zz-1", "a-b-2"]);
  assert.equal(links.get("zz-1")?.title, "Hit zz-1");
  assert.equal(links.get("a-b-2")?.title, "Hit a-b-2");
  assert.deepEqual(calls.sort(), ["beta.get", "widget.get"]);
});

const alphaSource = {
  name: "alpha.list",
  owner: "a",
  description: "A",
  collection: { space: "S", label: "A", columns: ["heading"] },
};
const betaSource = {
  name: "beta.list",
  owner: "b",
  description: "B",
  collection: { space: "S", label: "B", columns: ["caption"] },
};
const SOURCE_OPS = [alphaSource, betaSource];
const SOURCE_CFG = {
  sections: [
    { operation: alphaSource.name, titleField: "heading", referenceFields: ["tag", "rev"] },
    {
      operation: betaSource.name,
      titleField: "caption",
      referenceFields: ["loc"],
      requireReference: true,
      labelKey: "documents",
    },
  ],
};
const sourceInvoke = (op: string) =>
  Promise.resolve(
    op === alphaSource.name
      ? { items: [{ id: "a1", heading: "Repo Alpha", rev: "abc1234" }] }
      : {
          items: [
            { id: "b1", caption: "With Path", loc: "docs/a.md" },
            { id: "b2", caption: "No Path" },
          ],
        },
  );

void test("sources fails closed without props and renders custom declared sections", async () => {
  const calls: string[] = [];
  const emptyEl = await mount(
    Sources as UiReactComponent,
    makeCtx(SOURCE_OPS, (op) => {
      calls.push(op);
      return Promise.resolve({ items: [] });
    }),
  );
  assert.equal(calls.length, 0);
  assert.match(emptyEl.textContent, /unavailable/);
  const el = await mount(Sources as UiReactComponent, makeCtx(SOURCE_OPS, sourceInvoke), SOURCE_CFG);
  assert.match(el.textContent, /Repo Alpha.*abc1234/);
  assert.match(el.textContent, /With Path.*docs\/a\.md/);
  assert.doesNotMatch(el.textContent, /No Path/);
});

const GLOSSARY_OP = {
  name: "glossary-term.list",
  owner: "glossary-term",
  description: "Glossary",
  collection: {
    space: "Docs",
    label: "Glossary",
    titleField: "name",
    summaryField: "definition",
    columns: ["name"],
    locales: { en: { title: "Lexicon" }, ru: { title: "Лексикон" } },
  },
};
const CATALOG_PAGE = {
  pageId: "catalog",
  href: "#catalog",
  page: {
    id: "catalog",
    nodes: [
      {
        instanceId: "cat",
        componentId: "page.catalog",
        props: {
          collections: PRODUCT_MANAGEMENT_PRESET.views.collections,
          glossaryOperation: PRODUCT_MANAGEMENT_PRESET.views.glossaryOperation,
        },
      },
    ],
  },
};
const glossaryInvoke = () =>
  Promise.resolve({
    items: [{ id: "g1", entityType: "glossary-term", term: "Ignored", name: "Edge", definition: "Graph link" }],
  });

void test("search classifies groups strictly from props and drops unbound glossary heuristics", async () => {
  const ops = [GLOSSARY_OP];
  const dropped = searchProps({ pages: [CATALOG_PAGE], operations: ops });
  assert.deepEqual(dropped, { collections: {} });
  const unbound = await mount(Search as UiReactComponent, makeCtx(ops, glossaryInvoke), { query: "edge", ...dropped });
  assert.ok(unbound.querySelector('[data-search-group="entities"]'));
  assert.equal(unbound.querySelector('[data-search-group="glossary"]'), null);
  const bound = searchProps({
    pages: [CATALOG_PAGE, { pageId: "glossary", href: "#glossary", page: { id: "glossary", nodes: [] } }],
    operations: ops,
  });
  const grouped = await mount(Search as UiReactComponent, makeCtx(ops, glossaryInvoke), { query: "edge", ...bound });
  assert.ok(grouped.querySelector('[data-search-group="glossary"]'));
  assert.match(grouped.textContent, /Edge.*Graph link/);
  const custom = await mount(Search as UiReactComponent, makeCtx(ops, glossaryInvoke), {
    query: "edge",
    collections: { "glossary-term.list": { navigation: { searchGroup: { key: "lexicon", labelKey: "title" } } } },
  });
  assert.match(custom.querySelector('[data-search-group="lexicon"] > p')?.textContent ?? "", /Lexicon/);
});

const revision = { name: "rev.list", owner: "r", description: "R" };
const note = {
  name: "note.list",
  owner: "n",
  description: "N",
  collection: { space: "S", label: "Notes", columns: ["hd"] },
};

void test("home makes zero calls without props and renders custom preset bindings", async () => {
  const calls: string[] = [];
  const ops = [revision, note];
  await mount(
    Home as UiReactComponent,
    makeCtx(ops, (op) => {
      calls.push(op);
      return Promise.resolve({ items: [] });
    }),
  );
  assert.equal(calls.length, 0);
  const cfg = {
    revision: {
      operation: revision.name,
      titleField: "label",
      snapshotField: "sha",
      snapshotLength: 7,
      branchField: "br",
    },
    projection: { titleFields: ["hd"], summaryFields: ["body"], dateField: "at" },
    sections: [{ key: "notes", labelKey: "decisions", items: [{ kind: "list", operation: note.name }] }],
  };
  const el = await mount(
    Home as UiReactComponent,
    makeCtx(ops, (op) =>
      Promise.resolve(
        op === revision.name
          ? { items: [{ label: "demo", sha: "1234567890" }] }
          : { items: [{ id: "n1", hd: "Custom Note", body: "Detail", at: "2026-12-22" }] },
      ),
    ),
    cfg,
  );
  assert.equal(el.querySelector("header .ui-badge")?.textContent, "demo · 1234567");
  assert.match(el.textContent, /Custom Note/);
  assert.match(el.textContent, /Detail/);
});
