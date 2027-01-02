import PageLoadingPlugin from "../plugins/ui/page-loading/src/browser.tsx";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import "./dom.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { SharedReact } from "./ui-platform-widgets.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { graph, graphStorage, GRAPH_EVENTS, type GraphRow } from "../packages/contracts/graph/src/index.ts";
import {
  eventsCatalogOperation,
  eventsListInput,
  eventsListOperation,
  graphOperation,
  type ApplyInput,
  type EventsListInput,
} from "../packages/contracts/graph/src/operations.ts";
import type { UiComponentContext } from "../packages/contracts/ui/src/index.ts";
import { operations, operationRegistry } from "../packages/contracts/operations/src/index.ts";
import { createMemoryGraphStorage } from "../plugins/storage/graph-memory/src/index.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { createGraphOperations, graphOperations } from "../plugins/data/graph-operations/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { mountReactComponent } from "../plugins/interface/web/src/react-mount.tsx";
import { createComponentLookup } from "../plugins/interface/web/src/react-registry.tsx";
import AlertPlugin from "../plugins/ui/alert/src/browser.tsx";
import BadgePlugin from "../plugins/ui/badge/src/browser.tsx";
import ButtonPlugin from "../plugins/ui/button/src/browser.tsx";
import CardPlugin from "../plugins/ui/card/src/browser.tsx";
import CodeFramePlugin from "../plugins/ui/code-frame/src/browser.tsx";
import FilterBarPlugin from "../plugins/ui/filter-bar/src/browser.tsx";
import IconPlugin from "../plugins/ui/icon/src/browser.tsx";
import InputPlugin from "../plugins/ui/input/src/browser.tsx";
import CollectionView from "../plugins/ui/collection-view/src/browser.tsx";
import EventFeed from "../plugins/ui/event-feed/src/browser.tsx";
import CollectionProjection from "../plugins/ui/collection-projection/src/browser.tsx";
import TableView from "../plugins/ui/table/src/browser.tsx";
import PageHeaderPlugin from "../plugins/ui/page-header/src/browser.tsx";
import DialogPlugin from "../plugins/ui/dialog/src/browser.tsx";
import SegmentedChoicePlugin from "../plugins/ui/segmented-choice/src/browser.tsx";
import ViewDescriptionPlugin from "../plugins/ui/view-description/src/browser.tsx";
import ViewInspectorPlugin from "../plugins/ui/view-inspector/src/browser.tsx";
import ViewOptionsPlugin from "../plugins/ui/view-options/src/browser.tsx";
import ViewSelectorPlugin from "../plugins/ui/view-selector/src/browser.tsx";
import ViewToolsPlugin from "../plugins/ui/view-tools/src/browser.tsx";
import Disclosure from "../plugins/ui/disclosure/src/browser.tsx";
import Form from "../plugins/ui/form/src/browser.tsx";
import TabsPlugin from "../plugins/ui/tabs/src/browser.tsx";
import EventsView from "../plugins/page/logs/src/events.tsx";
import { ResponseCard } from "../plugins/page/logs/src/event-detail.tsx";
import { PRODUCT_MANAGEMENT_PRESET } from "../plugins/preset/product-management/src/index.ts";
import HomeView from "../plugins/page/home/src/browser.tsx";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
function makeHost(workspaceId: string) {
  let ws = workspaceId;
  const signal = new AbortController().signal;
  return {
    setWorkspace: (next: string) => void (ws = next),
    current: () => ({
      principal: { id: "alice" },
      workspaceId: ws,
      revision: "1",
      permissions: ["graph.read", "graph.apply"],
      opaque: undefined,
      signal,
    }),
    subscribe: () => () => {},
  };
}
function makeKernel(host: ReturnType<typeof makeHost>) {
  const resolveScope = (c: { workspaceId: string; principal: { id: string }; revision: string }) => ({
    graphId: c.workspaceId,
    subject: c.principal.id,
    revision: c.revision,
  });
  return createKernel({
    plugins: [
      createMemoryGraphStorage(),
      createGraph(),
      createGraphOperations({ resolveScope, onAccessChange: () => () => {} }),
      createGraphOperations({ resolveScope, onAccessChange: () => () => {}, mode: "events" }),
      createOperations({
        validator: createContractValidator(),
        host,
        providers: [{ token: graphOperations, owner: "graph-operations", prefix: "graph" }],
        allowRegistration: true,
      }),
    ],
    grants: {
      "graph-storage-memory": { read: [], provide: [graphStorage] },
      "system.graph": {
        read: [graphStorage],
        provide: [{ ...graph, extensions: GRAPH_EVENTS }],
      },
      "graph-operations": { read: [graph], provide: [graphOperations] },
      "events-operations": {
        read: [graph, operationRegistry],
        provide: [],
      },
      operations: {
        read: [graphOperations],
        provide: [operations, operationRegistry],
      },
    },
  });
}
const lookup = createComponentLookup(
  new Map([
    ["ui.alert", { render: AlertPlugin, framework: "react" }],
    ["ui.badge", { render: BadgePlugin, framework: "react" }],
    ["ui.button", { render: ButtonPlugin, framework: "react" }],
    ["ui.card", { render: CardPlugin, framework: "react" }],
    ["ui.code-frame", { render: CodeFramePlugin, framework: "react" }],
    ["ui.filter-bar", { render: FilterBarPlugin, framework: "react" }],
    ["ui.icon", { render: IconPlugin, framework: "react" }],
    ["ui.input", { render: InputPlugin, framework: "react" }],
    ["ui.collection-view", { render: CollectionView, framework: "react" }],
    ["ui.event-feed", { render: EventFeed, framework: "react" }],
    ["ui.collection-projection", { render: CollectionProjection, framework: "react" }],
    ["ui.table", { render: TableView, framework: "react" }],
    ["ui.page-header", { render: PageHeaderPlugin, framework: "react" }],
    ["ui.dialog", { render: DialogPlugin, framework: "react" }],
    ["ui.segmented-choice", { render: SegmentedChoicePlugin, framework: "react" }],
    ["ui.view-description", { render: ViewDescriptionPlugin, framework: "react" }],
    ["ui.view-inspector", { render: ViewInspectorPlugin, framework: "react" }],
    ["ui.view-options", { render: ViewOptionsPlugin, framework: "react" }],
    ["ui.view-selector", { render: ViewSelectorPlugin, framework: "react" }],
    ["ui.view-tools", { render: ViewToolsPlugin, framework: "react" }],
    ["ui.disclosure", { render: Disclosure, framework: "react" }],
    ["ui.field-label", { render: Form, framework: "react" }],
    ["ui.page-loading", { render: PageLoadingPlugin, framework: "react" }],
    ["ui.tabs", { render: TabsPlugin, framework: "react" }],
    ["page.events", { render: EventsView, framework: "react" }],
  ]),
);
const UI_OPS = [
  { name: "events.list", owner: "events-operations", description: "List events" },
  { name: "events.catalog", owner: "events-operations", description: "Event catalog" },
  {
    name: "task.list",
    owner: "entity.task",
    entityKind: "task",
    description: "List tasks",
    collection: { space: "Entities", label: "Tasks", columns: ["title"] },
  },
  {
    name: "adr.list",
    owner: "entity.adr",
    entityKind: "adr",
    description: "List ADRs",
    collection: { space: "Entities", label: "ADRs", columns: ["title"] },
  },
];
type InvokeFn = UiComponentContext["invoke"];
const decisions = { name: "adr.list", owner: "entity.adr", description: "List ADRs" };
async function mountView(
  comp: typeof EventsView | typeof HomeView,
  id: string,
  invoke: InvokeFn,
  props?: UiComponentContext["props"],
) {
  let el: HTMLElement | undefined;
  await SharedReact.act(async () => {
    el = mountReactComponent(comp, {
      instanceId: `${id}-main`,
      componentId: `view.${id}`,
      operations: UI_OPS,
      invoke,
      signal: new AbortController().signal,
      ...(props ? { props } : comp === HomeView ? { props: PRODUCT_MANAGEMENT_PRESET.views.home } : {}),
      renderBlock: () => document.createElement("div"),
      renderComponent: () => Promise.resolve(document.createElement("div")),
      component: lookup,
    });
    await new Promise((r) => setTimeout(r, 20));
  });
  assert.ok(el);
  return el;
}

async function seedGraphChanges(kernel: ReturnType<typeof makeKernel>) {
  const apply = (input: ApplyInput) => kernel.use(operations, (ops) => graphOperation.apply.call(ops, input));
  const c1: ApplyInput["changes"][number] = {
    kind: "support",
    value: {
      id: "node:t-1",
      fact: { kind: "node", value: { id: "t-1", entityType: "task", title: "Ship 100% events", version: 2 } },
      validFrom: "2026-01-01T00:00:00Z",
    },
  };
  await apply({ requestId: "req-1", changes: [c1] });
  await apply({ requestId: "req-1", changes: [c1] });
  await kernel.use(graph, (g) =>
    g.apply(
      { graphId: "ws-ev-1", subject: "alice", revision: "1" },
      "req-2",
      [{ kind: "node", value: { id: "t-1", entityType: "task", title: "Ship events v2" } }],
      new AbortController().signal,
    ),
  );
  await apply({
    requestId: "req-3",
    changes: [{ kind: "revoke", value: { id: "node:t-1", revokedAt: "2026-01-01T00:00:02Z" } }],
  });
}

async function checkEventCollection(invoke: InvokeFn) {
  const el = await mountView(EventsView, "events", invoke, { limit: 2 });
  assert.ok(el.textContent.includes("Ship events v2"));
  assert.deepEqual(
    [...el.querySelectorAll("thead th")].map((header) => header.textContent.trim()),
    ["Date and time", "Event", "Operation", "Result", "Executor", "On behalf of", "Source", "Duration"],
  );
  assert.equal(el.querySelectorAll('[data-testid="collection-day"]').length, 0);
  await actClick(el, "Load more");
  await SharedReact.act(() => new Promise((r) => setTimeout(r, 20)));
  assert.ok(el.textContent.includes("Ship 100% events"));
  assert.equal(el.querySelectorAll('[data-testid="collection-day"]').length, 0);
  assert.ok(![...el.querySelectorAll("button")].some((button) => button.textContent === "Load more"));
  location.hash = "#?tab=changes";
  const homeEl = await mountView(HomeView, "home", invoke);
  assert.ok(homeEl.textContent.includes("Ship events v2"));
  assert.ok(homeEl.querySelector('[data-testid="collection-view"]'));
  assert.ok(homeEl.querySelector('a[href="#events"]'));
  location.hash = "";
}

void test("events.list classifies created/updated, filters, paginates, isolates, and wires EventsView + HomeView", async () => {
  const host = makeHost("ws-ev-1");
  const kernel = makeKernel(host);
  await kernel.start();
  try {
    const invoke: InvokeFn = (name, input) => kernel.use(operations, (ops) => ops.invoke(name, input));
    const list = (input: EventsListInput) => kernel.use(operations, (ops) => eventsListOperation.call(ops, input));
    await seedGraphChanges(kernel);
    const p1 = await list({ limit: 2 });
    assert.deepEqual(
      p1.items.map((i) => i.topic),
      ["entity.deleted", "entity.updated"],
    );
    assert.ok(p1.cursor);
    const p2 = await list({ limit: 2, cursor: p1.cursor });
    assert.deepEqual(
      p2.items.map((i) => i.topic),
      ["entity.created"],
    );
    assert.equal((await list({ search: "100%" })).items.length, 1);
    await assert.rejects(() => list({ cursor: "99999999999999999999999999" }));
    await checkEventCollection(invoke);
    host.setWorkspace("ws-ev-2");
    assert.equal((await list({})).items.length, 0);
  } finally {
    await kernel.stop();
  }
});
const evItem = (seq: number | string, summary: string) => ({
  seq,
  id: `e${String(seq)}`,
  workspaceId: "w1",
  topic: "entity.updated",
  entityType: "task",
  entityId: `t-${String(seq)}`,
  actor: "alice",
  summary,
  payload: {},
  occurredAt: "2026-12-21T10:00:00Z",
});
const clickBtn = (el: HTMLElement, text: string) => {
  const btn = [...el.querySelectorAll<HTMLElement>("button, [role=tab]")].find((b) => b.textContent.includes(text));
  assert.ok(btn);
  btn.click();
};
const actClick = (el: HTMLElement, ...labels: string[]) =>
  SharedReact.act(async () => {
    for (const l of labels) clickBtn(el, l);
    await Promise.resolve();
  });
const actResolve = (fn: ((v: GraphRow) => void) | undefined, val: GraphRow) =>
  SharedReact.act(async () => {
    fn?.(val);
    await Promise.resolve();
  });
void test("EventsView guards double-click Load more and stale filter races", async () => {
  const pending: Array<(v: GraphRow) => void> = [];
  const catalog = [
    { topic: "entity.created", owner: "system.graph", triggerable: true, locales: { en: { title: "Created" } } },
    { topic: "entity.updated", owner: "system.graph", triggerable: true, locales: { en: { title: "Updated" } } },
  ];
  const el = await mountView(EventsView, "events", (name) =>
    name === eventsCatalogOperation.name
      ? Promise.resolve({ items: catalog })
      : new Promise<GraphRow>((r) => void pending.push(r)),
  );
  await actResolve(pending.shift(), { items: [] });
  assert.ok(el.textContent.includes("No events yet") && el.querySelector("input"));
  await actClick(el, "All");
  await actResolve(pending.shift(), { items: [evItem("2", "First page")], cursor: "2" });
  await actClick(el, "Load more", "Load more");
  assert.equal(pending.length, 1);
  await actResolve(pending.shift(), { items: [evItem(2, "Repeated event"), evItem("1", "Second page")] });
  assert.match(el.textContent, /First page.*Second page/s);
  assert.doesNotMatch(el.textContent, /Repeated event/);
  await actClick(el, "Filters");
  await actClick(el, "Created");
  await actClick(el, "Updated");
  const [staleReq, freshReq] = pending.splice(0, 2);
  await actResolve(freshReq, { items: [evItem(10, "Fresh match")] });
  await actResolve(staleReq, { items: [evItem(9, "Stale match")] });
  assert.ok(el.textContent.includes("Fresh match") && !el.textContent.includes("Stale match"));
});
void test("the collection honors the server cursor and retries failures", async () => {
  const cursors: Array<string | undefined> = [];
  const el = await mountView(EventsView, "events", (name, input) => {
    if (name === eventsCatalogOperation.name) return Promise.resolve({ items: [] });
    const { cursor } = eventsListInput.parse(input);
    cursors.push(cursor);
    if (!cursor) return Promise.resolve({ items: [], cursor: "3" });
    if (cursors.length === 2) return Promise.reject(new Error("temporary failure"));
    return Promise.resolve({ items: [{ ...evItem(2, "Older visible"), occurredAt: "2026-12-19T10:00:00Z" }] });
  });
  assert.doesNotMatch(el.textContent, /Hidden/);
  await actClick(el, "Load more");
  assert.match(el.textContent, /Could not load more events/);
  await actClick(el, "Load more");
  assert.match(el.textContent, /Older visible/);
  assert.deepEqual(cursors, [undefined, "3", "3"]);
  assert.ok(![...el.querySelectorAll("button")].some((button) => button.textContent === "Load more"));
});
void test("HomeView falls back to legacy summary when event log is empty on upgraded graph", async () => {
  location.hash = "#?tab=changes";
  const emptyInvoke: InvokeFn = (name) =>
    Promise.resolve(
      name === decisions.name
        ? { items: [{ id: "a-1", title: "Legacy ADR", updatedAt: "2026-12-20T00:00:00Z" }] }
        : { items: [] },
    );
  const homeEl = await mountView(HomeView, "home", emptyInvoke);
  assert.ok(homeEl.textContent.includes("Legacy ADR"));
  location.hash = "";
});

async function seedFillHistory(kernel: ReturnType<typeof makeKernel>, host: ReturnType<typeof makeHost>) {
  const scope = { graphId: "fill-events", subject: "alice", revision: "1" };
  const actor = { kind: "user" as const, id: "alice", name: "Alice" };
  const audit = {
    actor,
    via: "web" as const,
    effectivePrincipal: { id: "alice", revision: "1", scope: { permissions: [] } },
  };
  const base = { workspaceId: scope.graphId, occurredAt: "2026-12-23T10:00:00Z" };
  await kernel.use(graphStorage, (store) =>
    store.transaction(scope, host.current().signal, async (tx) => {
      await tx.record("fill-history", "ok", [
        {
          ...base,
          id: "chunk",
          topic: "fill.chunk.completed",
          entityId: "run",
          payload: { runId: "run", processed: 3, total: 5 },
          audit: { ...audit, causedBy: { eventId: "complete", actor, via: "web" } },
        },
        {
          ...base,
          id: "complete",
          topic: "operation.receipt",
          payload: { operation: "fill.run", outcome: "committed" },
          audit,
        },
      ]);
    }),
  );
}

async function mountResponseCard(event: {
  id: string;
  workspaceId: string;
  topic: string;
  occurredAt: string;
  payload: GraphRow;
}) {
  let el: HTMLElement | undefined;
  await SharedReact.act(async () => {
    el = mountReactComponent(({ context }) => SharedReact.createElement(ResponseCard, { context, event }), {
      instanceId: "resp-card",
      componentId: "view.events",
      operations: UI_OPS,
      invoke: () => Promise.resolve({}),
      signal: new AbortController().signal,
      renderBlock: () => document.createElement("div"),
      renderComponent: () => Promise.resolve(document.createElement("div")),
      component: lookup,
    });
    await Promise.resolve();
  });
  assert.ok(el);
  return el;
}

void test("ResponseCard renders full json · response block, truncation notice, and skips legacy receipts", async () => {
  const base = {
    id: "ev-rec-1",
    workspaceId: "w1",
    topic: "operation.receipt",
    occurredAt: "2026-12-28T08:00:00Z",
    payload: {
      operation: "task.get",
      outcome: "committed",
      response: { kind: "object", body: { id: "t-1", title: "Alpha", token: "[REDACTED]" } },
    },
  };
  const fullEl = await mountResponseCard(base);
  assert.ok(fullEl.querySelector('[data-testid="receipt-response-card"]'));
  assert.ok(fullEl.textContent.includes("json · response") && fullEl.textContent.includes('"Alpha"'));
  assert.ok(fullEl.textContent.includes("[REDACTED]") && !fullEl.textContent.includes("truncated"));
  const truncEl = await mountResponseCard({
    ...base,
    payload: {
      ...base.payload,
      response: { kind: "object", body: '{"preview":', truncated: true, originalBytes: 512000 },
    },
  });
  assert.ok(truncEl.textContent.includes("500.0 KB") && truncEl.textContent.includes("json · response"));
  const legacyEl = await mountResponseCard({
    ...base,
    payload: { ...base.payload, response: { kind: "object" } },
  });
  assert.equal(legacyEl.querySelector('[data-testid="receipt-response-card"]'), null);
});

void test("memory events attach fill progress to the receipt before filtering", async () => {
  const host = makeHost("fill-events");
  const kernel = makeKernel(host);
  await kernel.start();
  try {
    await seedFillHistory(kernel, host);
    const list = (input: EventsListInput) => kernel.use(operations, (ops) => eventsListOperation.call(ops, input));
    assert.deepEqual(
      (await list({})).items.map(({ id }) => id),
      ["complete"],
    );
    assert.deepEqual((await list({ runId: "run", outcome: "success" })).items[0]?.progress, {
      runId: "run",
      processed: 3,
      total: 5,
    });
    assert.deepEqual(
      (await list({ category: "technical" })).items.map(({ id }) => id),
      ["chunk"],
    );
  } finally {
    await kernel.stop();
  }
});

async function seedCategoryReceipts(kernel: ReturnType<typeof makeKernel>, host: ReturnType<typeof makeHost>) {
  const scope = { graphId: "rejected-read-events", subject: "alice", revision: "1" };
  const actor = { id: "alice", kind: "user" as const, name: "Alice" };
  const effectivePrincipal = { id: actor.id, revision: scope.revision, scope: { permissions: [] } };
  const base = { workspaceId: scope.graphId, audit: { actor, via: "web" as const, effectivePrincipal } };
  await kernel.use(graphStorage, (store) =>
    store.transaction(scope, host.current().signal, async (tx) => {
      await tx.record("rejected-read", "receipts", [
        {
          ...base,
          id: "denied-read",
          topic: "operation.receipt",
          entityType: "operation",
          entityId: "template.state",
          summary: "Read template state (denied)",
          occurredAt: "2026-12-23T10:00:00Z",
          payload: { operation: "template.state", mode: "read", outcome: "denied" },
        },
        {
          ...base,
          id: "applied-write",
          topic: "operation.receipt",
          entityId: "cmp-1",
          summary: "Update component (committed)",
          occurredAt: "2026-12-23T10:01:00Z",
          payload: { operation: "component.update", mode: "write", outcome: "committed" },
        },
      ]);
    }),
  );
}

void test("changes excludes rejected read receipts while errors and technical keep them", async () => {
  const host = makeHost("rejected-read-events");
  const kernel = makeKernel(host);
  await kernel.start();
  try {
    await seedCategoryReceipts(kernel, host);
    const list = (input: EventsListInput) => kernel.use(operations, (ops) => eventsListOperation.call(ops, input));
    assert.deepEqual(
      (await list({})).items.map(({ id }) => id),
      ["applied-write"],
    );
    assert.deepEqual(
      (await list({ category: "errors" })).items.map(({ id }) => id),
      ["denied-read"],
    );
    assert.deepEqual(
      (await list({ category: "technical" })).items.map(({ id }) => id),
      ["denied-read"],
    );
  } finally {
    await kernel.stop();
  }
});
