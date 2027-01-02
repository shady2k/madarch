import PageLoading from "../plugins/ui/page-loading/src/browser.tsx";
import "./dom.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { graphRow, type GraphRow } from "../packages/contracts/graph/src/index.ts";
import { graphOperation } from "../packages/contracts/graph/src/operations.ts";
import type { UiComponentContext } from "../packages/contracts/ui/src/index.ts";
import { mountReactComponent } from "../plugins/interface/web/src/react-mount.tsx";
import { createComponentLookup } from "../plugins/interface/web/src/react-registry.tsx";
import Alert from "../plugins/ui/alert/src/browser.tsx";
import Badge from "../plugins/ui/badge/src/browser.tsx";
import Button from "../plugins/ui/button/src/browser.tsx";
import Card from "../plugins/ui/card/src/browser.tsx";
import Icon from "../plugins/ui/icon/src/browser.tsx";
import CollectionProjection from "../plugins/ui/collection-projection/src/browser.tsx";
import CollectionView from "../plugins/ui/collection-view/src/browser.tsx";
import EventFeed from "../plugins/ui/event-feed/src/browser.tsx";
import TableView from "../plugins/ui/table/src/browser.tsx";
import PageHeader from "../plugins/ui/page-header/src/browser.tsx";
import Sheet from "../plugins/ui/sheet/src/browser.tsx";
import Tabs from "../plugins/ui/tabs/src/browser.tsx";
import { PRODUCT_MANAGEMENT_PRESET } from "../plugins/preset/product-management/src/index.ts";
import Home from "../plugins/page/home/src/browser.tsx";
import { parseHomeConfig } from "../plugins/page/home/src/config.ts";
import { loadHome } from "../plugins/page/home/src/data.ts";
import EventsView from "../plugins/page/logs/src/events.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const lookup = createComponentLookup(
  new Map<string, { render: typeof Home; framework: "react" }>([
    ["ui.alert", { render: Alert as typeof Home, framework: "react" }],
    ["ui.badge", { render: Badge as typeof Home, framework: "react" }],
    ["ui.button", { render: Button as typeof Home, framework: "react" }],
    ["ui.card", { render: Card as typeof Home, framework: "react" }],
    ["ui.icon", { render: Icon as typeof Home, framework: "react" }],
    ["ui.collection-view", { render: CollectionView as typeof Home, framework: "react" }],
    ["ui.event-feed", { render: EventFeed as typeof Home, framework: "react" }],
    ["ui.collection-projection", { render: CollectionProjection as typeof Home, framework: "react" }],
    ["ui.table", { render: TableView as typeof Home, framework: "react" }],
    ["ui.page-header", { render: PageHeader as typeof Home, framework: "react" }],
    ["ui.sheet", { render: Sheet as typeof Home, framework: "react" }],
    ["ui.page-loading", { render: PageLoading as typeof Home, framework: "react" }],
    ["ui.tabs", { render: Tabs as typeof Home, framework: "react" }],
    ["page.events", { render: EventsView as typeof Home, framework: "react" }],
  ]),
);

const op = (name: string, label?: string) => ({
  name,
  owner: name.split(".")[0] ?? name,
  description: name,
  ...(label ? { entityKind: name.split(".")[0] ?? name, collection: { space: "S", label, columns: ["title"] } } : {}),
});

const files = op("file.list", "Files");
const fillStatus = op("fill.status");
const connections = op("connections.list");
const components = op("component.list");
const diagrams = op("diagram.list");
const decisions = op("adr.list", "Decisions");
const audit = op("audit.list");
const events = op("events.list");
const workspace = op("workspace.current");

async function mountHome(
  operations: UiComponentContext["operations"],
  invoke: UiComponentContext["invoke"],
  props: UiComponentContext["props"] = PRODUCT_MANAGEMENT_PRESET.views.home,
  pages?: UiComponentContext["pages"],
) {
  let el: HTMLElement | undefined;
  await SharedReact.act(async () => {
    el = mountReactComponent(Home, {
      instanceId: "home-reg",
      componentId: "page.home",
      operations,
      invoke,
      signal: new AbortController().signal,
      renderBlock: () => document.createElement("div"),
      renderComponent: () => Promise.resolve(document.createElement("div")),
      component: lookup,
      props,
      ...(pages ? { pages } : {}),
    });
    await new Promise((r) => setTimeout(r, 20));
  });
  assert.ok(el);
  return el;
}

const cardByTitle = (root: HTMLElement, title: string) =>
  [...root.querySelectorAll("section.home-reading-group")].find((s) => s.querySelector("h3")?.textContent === title);

void test("ProjectMap renders Files card for populated and error, and omits empty or unregistered", async () => {
  const prev = location.hash;
  location.hash = "#page/home";
  try {
    const ops = [files];
    const populated = await mountHome(ops, (name) =>
      Promise.resolve(name === files.name ? { items: [{ id: "f-1", path: "src/app.ts" }] } : { items: [] }),
    );
    const filesCard = cardByTitle(populated, "Files");
    assert.ok(filesCard);
    assert.ok(filesCard.textContent.includes("src/app.ts"));
    assert.equal(filesCard.getAttribute("data-variant"), "reading");
    assert.equal(filesCard.classList.contains("ui-card"), false);
    assert.ok(filesCard.querySelector('a[href^="#object/file/"] svg'));

    const empty = await mountHome(ops, () => Promise.resolve({ items: [] }));
    assert.equal(cardByTitle(empty, "Files"), undefined);

    const failed = await mountHome(ops, (name) =>
      name === files.name ? Promise.reject(new Error("boom")) : Promise.resolve({ items: [] }),
    );
    assert.ok(cardByTitle(failed, "Files")?.textContent.includes("Couldn't load records."));

    const missing = await mountHome([], () => Promise.resolve({ items: [] }));
    assert.equal(cardByTitle(missing, "Files"), undefined);
  } finally {
    location.hash = prev;
  }
});

const starterProps = {
  projection: { titleFields: ["title"] },
  sections: [
    { key: "samples", labelKey: "Samples", items: [{ kind: "list", operation: "sample.list" }] },
    { key: "other", labelKey: "Other", items: [{ kind: "list", operation: "other.list" }] },
  ],
};

void test("ProjectMap skips empty collections and updates first-run guidance as the workspace changes", async () => {
  const prev = location.hash;
  location.hash = "#page/home";
  try {
    const sample = op("sample.list", "Samples");
    const ops = [sample, op("other.list", "Other"), op(graphOperation.counts.name), fillStatus];
    const collections = new Set(ops.filter((descriptor) => descriptor.collection).map(({ name }) => name));
    let count = 0;
    let running = false;
    const calls: string[] = [];
    const invoke: UiComponentContext["invoke"] = (name) => {
      calls.push(name);
      if (name === graphOperation.counts.name) return Promise.resolve({ "sample.list": count, "other.list": 0 });
      if (name === fillStatus.name) return Promise.resolve({ running });
      return Promise.resolve({ items: [{ id: "r-1", title: "A sample" }] });
    };
    const empty = await mountHome(ops, invoke, starterProps);
    assert.equal(empty.querySelectorAll("section.ui-card li").length, 3);
    assert.ok(empty.querySelector('a[href="#catalog"]'));
    assert.deepEqual(
      calls.filter((name) => collections.has(name)),
      [],
    );
    running = true;
    const filling = await mountHome(ops, invoke, starterProps);
    assert.equal(filling.querySelector("section.ui-card"), null);
    running = false;
    count = 1;
    const partial = await mountHome(ops, invoke, starterProps);
    assert.ok(cardByTitle(partial, "Samples")?.textContent.includes("A sample"));
    assert.equal(cardByTitle(partial, "Other"), undefined);
    assert.deepEqual(
      calls.filter((name) => collections.has(name)),
      [sample.name],
    );
  } finally {
    location.hash = prev;
  }
});

const connectedPages: NonNullable<UiComponentContext["pages"]> = [
  { pageId: "catalog", href: "#catalog", page: { id: "catalog", title: "Catalog", nodes: [] } },
  { pageId: "sources", href: "#sources", page: { id: "sources", title: "Sources", nodes: [] } },
  {
    pageId: "automations",
    href: "#automations",
    page: {
      id: "automations",
      title: "Automations",
      nodes: [
        {
          componentId: "page.automations",
          instanceId: "automations-main",
          props: {
            automations: {
              defaultWorkflow: { id: "fill-from-sources", operation: "fill.run" },
              operations: { run: { start: "automation.run.start" } },
            },
          },
        },
      ],
    },
  },
];

void test("FirstRun offers fill first when a source is connected and fill is available", async () => {
  const prev = location.hash;
  location.hash = "#page/home";
  try {
    const ops = [
      op("graph.counts"),
      connections,
      op("connections.connect"),
      fillStatus,
      op("fill.run"),
      op("automation.run.start"),
    ];
    const calls: string[] = [];
    const invoke: UiComponentContext["invoke"] = (name) => {
      calls.push(name);
      if (name === graphOperation.counts.name) return Promise.resolve({});
      if (name === connections.name) return Promise.resolve({ items: [{ id: "src-1" }] });
      if (name === fillStatus.name) return Promise.resolve({ running: false });
      return Promise.resolve({ items: [] });
    };
    const el = await mountHome(ops, invoke, starterProps, connectedPages);
    assert.ok(calls.includes(connections.name));
    assert.ok(el.textContent.includes("Source connected."));
    assert.ok(el.textContent.includes("Done"));
    const links = [...el.querySelectorAll("a")];
    const fill = links.find((link) => link.textContent.trim() === "Fill…");
    assert.ok(fill);
    assert.equal(fill.getAttribute("href"), "#automations/fill-from-sources/run");
    assert.equal(fill.getAttribute("data-variant"), "default");
    const catalog = links.find((link) => link.textContent.trim() === "Create a record");
    assert.ok(catalog);
    assert.equal(catalog.getAttribute("href"), "#catalog");
    assert.equal(catalog.getAttribute("data-variant"), "outline");
    const another = links.find((link) => link.textContent.trim() === "Connect another source");
    assert.ok(another);
    assert.equal(another.getAttribute("href"), "#sources/connect");
  } finally {
    location.hash = prev;
  }
});

void test("ProjectMap displays both component and diagram architecture cards when registered", async () => {
  const prev = location.hash;
  location.hash = "#page/home";
  try {
    const ops = [op("component.list", "Components"), op("diagram.list", "Diagrams")];
    const el = await mountHome(ops, (name) => {
      if (name === components.name) return Promise.resolve({ items: [{ id: "cmp-1", title: "API Gateway" }] });
      if (name === diagrams.name) return Promise.resolve({ items: [{ id: "dgm-1", title: "System Map" }] });
      return Promise.resolve({ items: [] });
    });
    assert.ok(cardByTitle(el, "Components")?.textContent.includes("API Gateway"));
    assert.ok(cardByTitle(el, "Diagrams")?.textContent.includes("System Map"));
  } finally {
    location.hash = prev;
  }
});

void test("What changed includes fresh ADR past card limit of 5 when event log is empty", async () => {
  const prev = location.hash;
  location.hash = "#page/home";
  const adrs = Array.from({ length: 6 }, (_, i) => ({
    id: `adr-${String(i + 1)}`,
    title: `Decision ${String(i + 1)}`,
    updatedAt: `2026-12-0${String(i + 1)}T00:00:00Z`,
  }));
  const calls: Array<[string, GraphRow]> = [];
  try {
    const el = await mountHome([decisions, events], (name, input) => {
      const data = graphRow.parse(input ?? {});
      calls.push([name, data]);
      if (name === decisions.name) {
        const lim = typeof data.limit === "number" ? data.limit : 100;
        return Promise.resolve({ items: adrs.slice(0, lim) });
      }
      return Promise.resolve({ items: [] });
    });
    const mapLinks = [...(cardByTitle(el, "Decisions")?.querySelectorAll("li") ?? [])];
    assert.equal(mapLinks.length, 5);
    const changesTab = el.querySelector<HTMLElement>('[data-tab-id="changes"]');
    assert.ok(changesTab);
    await SharedReact.act(async () => {
      changesTab.click();
      await Promise.resolve();
    });
    const panel = el.querySelector('[role="tabpanel"]');
    const first = panel?.querySelector("tbody tr")?.textContent;
    assert.ok(first?.includes("Decision 6"));
    assert.ok(calls.some(([n, i]) => n === decisions.name && !i.limit));
  } finally {
    location.hash = prev;
  }
});

void test("Changes tab passes declared events.operation to view.events when events.list is absent", async () => {
  const prev = location.hash;
  location.hash = "#?tab=changes";
  const calls: string[] = [];
  const ev = {
    seq: 1,
    id: "ev-1",
    topic: "entity.updated",
    entityType: "adr",
    entityId: "a-1",
    actor: "alice",
    summary: "Audit event visible",
    payload: {},
    occurredAt: "2026-12-22T10:00:00Z",
  };
  try {
    const props = {
      ...PRODUCT_MANAGEMENT_PRESET.views.home,
      events: { operation: "audit.list", input: { limit: 1 }, displayLimit: 10 },
    };
    const el = await mountHome(
      [audit],
      (name) => {
        calls.push(name);
        return Promise.resolve(name === audit.name ? { items: [ev] } : { items: [] });
      },
      props,
    );
    assert.ok(el.textContent.includes("Audit event visible"));
    assert.ok(!el.textContent.includes("Events unavailable"));
    assert.ok(calls.length >= 2 && calls.every((n) => n === audit.name));
  } finally {
    location.hash = prev;
  }
});

const PAR_NAMES = [
  "template.state",
  "workspace.current",
  "repository.list",
  "events.list",
  "statement.page",
  "adr.list",
];
void test("loadHome starts metadata, statements, and section reads in parallel with slow events/workspace", async () => {
  const started: string[] = [];
  let allStarted: () => void = () => undefined;
  const startedBarrier = new Promise<void>((resolve) => {
    allStarted = resolve;
  });
  const pending: Record<string, (value: GraphRow) => void> = {};
  const ctx: UiComponentContext = {
    instanceId: "home-par",
    componentId: "page.home",
    operations: PAR_NAMES.map((name) => op(name, name === decisions.name ? "Decisions" : undefined)),
    invoke: (name) => {
      started.push(name);
      if (started.length === PAR_NAMES.length) allStarted();
      if (name !== events.name && name !== workspace.name) return Promise.resolve({ items: [] });
      return new Promise<GraphRow>((resolve) => {
        pending[name] = resolve;
      });
    },
    signal: new AbortController().signal,
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
    component: lookup,
  };
  const promise = loadHome(ctx, parseHomeConfig(PRODUCT_MANAGEMENT_PRESET.views.home));
  await startedBarrier;
  assert.deepEqual(
    PAR_NAMES.filter((n) => !started.includes(n)),
    [],
  );
  pending["events.list"]?.({ items: [{ id: "e1" }] });
  pending["workspace.current"]?.({ workspace: { name: "Alpha" } });
  const data = await promise;
  assert.equal(data.hasEvents, true);
  assert.equal(data.project, "Alpha");
});
