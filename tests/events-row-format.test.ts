import PageLoadingPlugin from "../plugins/ui/page-loading/src/browser.tsx";
import "./dom.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { graphRow, type GraphRow } from "../packages/contracts/graph/src/index.ts";
import {
  eventsCatalogOperation,
  eventsListOperation,
  graphOperation,
} from "../packages/contracts/graph/src/operations.ts";
import { installLocalization, localization } from "../packages/contracts/i18n/src/index.ts";
import { bootLocalization } from "../plugins/platform/i18n/src/browser.ts";
import type { UiComponentContext } from "../packages/contracts/ui/src/index.ts";
import { mountReactComponent } from "../plugins/interface/web/src/react-mount.tsx";
import { createComponentLookup } from "../plugins/interface/web/src/react-registry.tsx";
import AlertPlugin from "../plugins/ui/alert/src/browser.tsx";
import BadgePlugin from "../plugins/ui/badge/src/browser.tsx";
import ButtonPlugin from "../plugins/ui/button/src/browser.tsx";
import FilterBarPlugin from "../plugins/ui/filter-bar/src/browser.tsx";
import CollectionView from "../plugins/ui/collection-view/src/browser.tsx";
import TabsPlugin from "../plugins/ui/tabs/src/browser.tsx";
import TableView from "../plugins/ui/table/src/browser.tsx";
import IconPlugin from "../plugins/ui/icon/src/browser.tsx";
import InputPlugin from "../plugins/ui/input/src/browser.tsx";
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
import EventsView from "../plugins/page/logs/src/events.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type InputProps = NonNullable<Parameters<typeof InputPlugin>[0]["props"]>;
const InputRow = (p: Parameters<typeof InputPlugin>[0]) => {
  const { onChange, ...rest } = p.props ?? {};
  return InputPlugin({ ...p, props: { ...rest, onInput: onChange } as InputProps });
};
const lookup = createComponentLookup(
  new Map([
    ["ui.alert", { render: AlertPlugin, framework: "react" }],
    ["ui.badge", { render: BadgePlugin, framework: "react" }],
    ["ui.button", { render: ButtonPlugin, framework: "react" }],
    ["ui.filter-bar", { render: FilterBarPlugin, framework: "react" }],
    ["ui.collection-view", { render: CollectionView, framework: "react" }],
    ["ui.tabs", { render: TabsPlugin, framework: "react" }],
    ["ui.table", { render: TableView, framework: "react" }],
    ["ui.icon", { render: IconPlugin, framework: "react" }],
    ["ui.input", { render: InputRow, framework: "react" }],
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
  ]),
);

const OPS = [
  { name: "events.list", owner: "events-operations", description: "List events" },
  { name: "events.catalog", owner: "events-operations", description: "List registered events" },
  { name: "graph.show", owner: "graph-operations", description: "Show node" },
  {
    name: "component.list",
    owner: "entity.component",
    description: "List components",
    collection: {
      space: "Entities",
      label: "Components",
      columns: ["title"],
      locales: {
        en: { title: "Component", label: "Components" },
        ru: { title: "Компонент", label: "Компоненты" },
      },
    },
  },
];

const RAW_REL = "depends_on:cmp-entity-task:cmp-graph";
const REL_EVENT = {
  seq: 2,
  id: "req-1:0",
  topic: "relation.created",
  entityId: RAW_REL,
  summary: RAW_REL,
  actor: "alice",
  occurredAt: "2026-12-21T10:30:00Z",
  payload: { relationType: "depends_on" },
};
const COLON_EVENT = {
  seq: 1,
  id: "req-2:0",
  topic: "entity.created",
  entityType: "component",
  entityId: "cmp-api",
  summary: "api:v1:beta",
  actor: "alice",
  occurredAt: "2026-12-21T10:00:00Z",
};
const NODES: Readonly<Record<string, string>> = {
  "cmp-entity-task": "Task Entity",
  "cmp-graph": "Graph Core",
};

const flush = () => new Promise((r) => setTimeout(r, 20));
async function mountEvents(
  invoke: UiComponentContext["invoke"],
  operations: UiComponentContext["operations"] = OPS,
): Promise<HTMLElement> {
  let el: HTMLElement | undefined;
  await SharedReact.act(async () => {
    el = mountReactComponent(EventsView, {
      instanceId: "ev-format",
      componentId: "page.events",
      operations,
      invoke,
      signal: new AbortController().signal,
      renderBlock: () => document.createElement("div"),
      renderComponent: () => Promise.resolve(document.createElement("div")),
      component: lookup,
    });
    await flush();
  });
  assert.ok(el);
  document.body.appendChild(el);
  return el;
}

const field = (input: GraphRow, key: "search" | "id") => {
  const v = input[key];
  return typeof v === "string" ? v : "";
};
const filterEvents = (search: string) => {
  const q = search.toLowerCase();
  const all = [REL_EVENT, COLON_EVENT];
  return q ? all.filter((e) => [e.topic, e.summary, e.entityId].some((v) => v.toLowerCase().includes(q))) : all;
};
const CATALOG = [
  {
    topic: "entity.created",
    owner: "system.graph",
    triggerable: true,
    locales: { en: { title: "Created" }, ru: { title: "Создано" } },
  },
  {
    topic: "entity.updated",
    owner: "system.graph",
    triggerable: true,
    locales: { en: { title: "Updated" }, ru: { title: "Изменено" } },
  },
  {
    topic: "entity.deleted",
    owner: "system.graph",
    triggerable: true,
    locales: { en: { title: "Deleted" }, ru: { title: "Удалено" } },
  },
  {
    topic: "relation.created",
    owner: "system.graph",
    triggerable: true,
    locales: { en: { title: "Relation added" }, ru: { title: "Связь добавлена" } },
  },
  {
    topic: "relation.updated",
    owner: "system.graph",
    triggerable: true,
    locales: { en: { title: "Relation order updated" }, ru: { title: "Порядок связей изменён" } },
  },
  {
    topic: "relation.deleted",
    owner: "system.graph",
    triggerable: true,
    locales: { en: { title: "Relation removed" }, ru: { title: "Связь удалена" } },
  },
  {
    topic: "operation.receipt",
    owner: "operation-receipts",
    triggerable: false,
    locales: { en: { title: "Operation" }, ru: { title: "Операция" } },
  },
];
const makeInvoke =
  (calls: Array<[string, GraphRow]>, failRef: { fail: boolean }): UiComponentContext["invoke"] =>
  (name, input) => {
    const row = graphRow.parse(input ?? {});
    calls.push([name, row]);
    if (name === eventsListOperation.name) return Promise.resolve({ items: filterEvents(field(row, "search")) });
    if (name === eventsCatalogOperation.name) return Promise.resolve({ items: CATALOG });
    if (name === graphOperation.show.name) {
      const id = field(row, "id");
      if (failRef.fail && id === "cmp-entity-task") return Promise.reject(new Error("transient"));
      const title = NODES[id];
      return Promise.resolve(title ? { status: "found", id, title } : { status: "unknown" });
    }
    return Promise.resolve({ items: [] });
  };

const fmtTime = (lang: string) =>
  new Intl.DateTimeFormat(lang, {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  })
    .format(new Date(REL_EVENT.occurredAt))
    .replace(/\./g, "");

function checkLinksAndFilters(el: HTMLElement) {
  assert.ok(el.querySelector('input[placeholder="Поиск по событиям"]'));
  assert.equal(el.querySelector('[data-testid="view-description"]'), null);
  assert.ok(el.querySelector('[data-testid="event-row"] a[href="#events/req-1%3A0"]'));
  assert.ok(!el.querySelector('[role="dialog"]'));
}

async function checkSearch(el: HTMLElement, calls: Array<[string, GraphRow]>) {
  const input = el.querySelector<HTMLInputElement>("input");
  assert.ok(input);
  assert.equal(input.placeholder, "Поиск по событиям");
  await SharedReact.act(async () => {
    input.value = "Task Entity";
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
    await flush();
  });
  assert.equal(el.querySelectorAll('[data-testid="event-row"]').length, 1);
  assert.ok(el.textContent.includes("Task Entity → Graph Core"));
  assert.ok(calls.some(([n, i]) => n === eventsListOperation.name && field(i, "search") === "cmp-entity-task"));
}

void test("EventsView renders six-column rows, links to details and resolves names", async () => {
  const [prior, pref, lang] = [localization(), localStorage.getItem("madarch.language"), document.documentElement.lang];
  const [calls, priorPointer] = [[] as Array<[string, GraphRow]>, document.body.style.pointerEvents];
  try {
    document.body.style.pointerEvents = "";
    localStorage.setItem("madarch.language", "ru");
    await bootLocalization({});
    const ruEl = await mountEvents(makeInvoke(calls, { fail: false }));
    assert.equal(ruEl.querySelectorAll("section.ui-card").length, 0);
    assert.equal(ruEl.querySelector('[data-testid="collection-day"]'), null);
    const [r0, r1] = ruEl.querySelectorAll('[data-testid="event-row"] td:nth-child(2) > div > div > :first-child');
    assert.ok(r0 && r1);
    assert.equal(r0.textContent, "Task Entity → Graph Core");
    assert.equal(r1.textContent, "api:v1:beta");
    assert.ok(!ruEl.textContent.includes("[component]"));
    assert.ok(!ruEl.textContent.includes(RAW_REL));
    assert.equal(ruEl.querySelector('[data-testid="event-row"] td:first-child')?.textContent, fmtTime("ru"));
    checkLinksAndFilters(ruEl);
    await checkSearch(ruEl, calls);
    localStorage.setItem("madarch.language", "en");
    await bootLocalization({});
    const enEl = await mountEvents(makeInvoke([], { fail: false }));
    assert.equal(enEl.querySelector('[data-testid="collection-day"]'), null);
    assert.equal(enEl.querySelector('[data-testid="event-row"] td:first-child')?.textContent, fmtTime("en"));
    assert.ok(!enEl.textContent.includes("[component]"));
  } finally {
    document.body.style.pointerEvents = priorPointer;
    document.body.innerHTML = "";
    installLocalization(prior);
    document.documentElement.lang = lang;
    if (pref === null) localStorage.removeItem("madarch.language");
    else localStorage.setItem("madarch.language", pref);
  }
});

const RECEIPT_EVENT = {
  seq: 4,
  id: "req-receipt",
  topic: "operation.receipt",
  entityId: "rec-1",
  occurredAt: "2026-12-26T00:08:41Z",
  payload: { operation: "translation.run", mode: "write", outcome: "committed", durationMs: 55.14 },
};
const AUTH_EVENT = {
  seq: 5,
  id: "req-auth",
  topic: "auth.request.rejected",
  entityType: "auth.request",
  entityId: "/api/operations",
  occurredAt: "2026-12-26T00:07:14Z",
  payload: { reason: "anonymous", source: "/api/operations", count: 1 },
};
const cellText = (row: Element, index: number): string =>
  row.querySelector(`td:nth-child(${String(index)})`)?.textContent ?? "";
const resultVariant = (row: Element): string | null =>
  row.querySelector("td:nth-child(3) [data-variant]")?.getAttribute("data-variant") ?? null;

function checkReceiptRow(row: Element): void {
  assert.equal(cellText(row, 3), "Запись");
  assert.equal(resultVariant(row), "code");
  assert.equal(cellText(row, 7), "55 мс");
  assert.doesNotMatch(cellText(row, 1), /\./);
}

function checkAuthRow(row: Element): void {
  assert.equal(cellText(row, 3), "Ошибка · 401");
  assert.equal(resultVariant(row), "attention");
  assert.equal(cellText(row, 4), "—");
  assert.equal(cellText(row, 5), "—");
  assert.equal(cellText(row, 6), "—");
  assert.equal(cellText(row, 7), "не измерено");
}

void test("Event rows use compact time, rounded durations and outcome-specific results", async () => {
  const [prior, pref, lang] = [localization(), localStorage.getItem("madarch.language"), document.documentElement.lang];
  try {
    localStorage.setItem("madarch.language", "ru");
    await bootLocalization({});
    const el = await mountEvents((name) =>
      Promise.resolve(name === eventsListOperation.name ? { items: [RECEIPT_EVENT, AUTH_EVENT] } : { items: [] }),
    );
    try {
      await flush();
      await flush();
      const rows = [...el.querySelectorAll('[data-testid="event-row"]')];
      assert.equal(rows.length, 2);
      const receipt = rows.find((row) => cellText(row, 3) === "Запись");
      assert.ok(receipt);
      checkReceiptRow(receipt);
      const auth = rows.find((row) => cellText(row, 3) === "Ошибка · 401");
      assert.ok(auth);
      checkAuthRow(auth);
    } finally {
      el.remove();
    }
  } finally {
    document.body.innerHTML = "";
    installLocalization(prior);
    document.documentElement.lang = lang;
    if (pref === null) localStorage.removeItem("madarch.language");
    else localStorage.setItem("madarch.language", pref);
  }
});

void test("EventsView retries name lookup after the page is reloaded", async () => {
  const [failRef, calls] = [{ fail: true }, [] as Array<[string, GraphRow]>];
  const el = await mountEvents(makeInvoke(calls, failRef));
  assert.doesNotMatch(el.textContent, /Label unavailable|Название недоступно/);
  assert.match(el.textContent, /Relation added|Связь добавлена/);
  el.remove();
  failRef.fail = false;
  const reloaded = await mountEvents(makeInvoke(calls, failRef));
  assert.match(reloaded.textContent, /Task Entity → Graph Core/);
  assert.equal(
    calls.filter(([n, i]) => n === graphOperation.show.name && field(i, "id") === "cmp-entity-task").length,
    2,
  );
  reloaded.remove();
});

void test("EventsView links automation run events to the run details screen", async () => {
  const item = {
    seq: 3,
    id: "automation-queued:run-7",
    topic: "automation.queued",
    entityType: "automation.run",
    entityId: "run-7",
    summary: "Fill from sources",
    actor: "alice",
    occurredAt: "2026-12-24T12:00:00Z",
    payload: { ruleId: "fill-from-sources" },
  };
  const el = await mountEvents(() => Promise.resolve({ items: [item] }));
  try {
    await flush();
    await flush();
    const link = el.querySelector<HTMLAnchorElement>('a[href="#automations/fill-from-sources/runs/run-7"]');
    assert.ok(link);
    assert.match(link.textContent, /Fill from sources/);
  } finally {
    el.remove();
  }
});

void test("EventsView reflects server total in header badge and view-count", async () => {
  const [prior, pref, lang] = [localization(), localStorage.getItem("madarch.language"), document.documentElement.lang];
  try {
    localStorage.setItem("madarch.language", "ru");
    await bootLocalization({});
    const el = await mountEvents((name) =>
      name === eventsCatalogOperation.name
        ? Promise.resolve({ items: CATALOG })
        : Promise.resolve({ items: [REL_EVENT, COLON_EVENT], cursor: "1", total: 12 }),
    );
    try {
      await flush();
      assert.equal(el.querySelector('[data-testid="events-count"]')?.textContent.trim(), "12");
      assert.equal(el.querySelector('[data-testid="view-count"]')?.textContent.trim(), "2 из 12");
    } finally {
      el.remove();
    }
  } finally {
    document.body.innerHTML = "";
    installLocalization(prior);
    document.documentElement.lang = lang;
    if (pref === null) localStorage.removeItem("madarch.language");
    else localStorage.setItem("madarch.language", pref);
  }
});

const ORPHAN_RECEIPT = {
  seq: 9,
  id: "receipt-orphan",
  topic: "operation.receipt",
  summary: "removed.op (committed)",
  occurredAt: "2026-12-26T10:00:00Z",
  payload: { operation: "removed.op", mode: "write", outcome: "committed" },
};

void test("EventsView reports missing translation and shows historical title for removed operation receipt", async () => {
  const [prior, pref, lang] = [localization(), localStorage.getItem("madarch.language"), document.documentElement.lang];
  const [errors, origError] = [[] as string[], console.error];
  console.error = (...args: (object | string | number | boolean | null | undefined)[]) =>
    void errors.push(args.map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg))).join(" "));
  try {
    localStorage.setItem("madarch.language", "ru");
    await bootLocalization({});
    const el = await mountEvents((name) =>
      name === eventsCatalogOperation.name
        ? Promise.resolve({ items: CATALOG })
        : Promise.resolve({ items: [ORPHAN_RECEIPT] }),
    );
    try {
      await flush();
      assert.ok(
        errors.some((e) => e.includes("Missing presentation translation") && e.includes("removed.op")),
        `expected missing translation diagnostic for removed.op, got: ${JSON.stringify(errors)}`,
      );
      const rowText = el.querySelector('[data-testid="event-row"] td:nth-child(2)')?.textContent ?? "";
      assert.equal(rowText, "Ошибка: неизвестная операция");
      assert.ok(!rowText.includes("removed.op"));
      assert.ok(!rowText.includes("Название недоступно"));
    } finally {
      el.remove();
    }
  } finally {
    console.error = origError;
    document.body.innerHTML = "";
    installLocalization(prior);
    document.documentElement.lang = lang;
    if (pref === null) localStorage.removeItem("madarch.language");
    else localStorage.setItem("madarch.language", pref);
  }
});

const loadEntityOp = (name: string) => {
  const dir = join(import.meta.dir, "..", "plugins", "entity", name, "locales");
  return {
    name: `${name}.list`,
    owner: name,
    description: name,
    collection: {
      space: "Entities",
      label: name,
      columns: ["id"],
      locales: {
        en: JSON.parse(readFileSync(join(dir, "en.json"), "utf8")) as Record<string, string>,
        ru: JSON.parse(readFileSync(join(dir, "ru.json"), "utf8")) as Record<string, string>,
      },
    },
  };
};

const REL_FALLBACK_ITEMS = [
  {
    seq: 10,
    id: "rel-1",
    topic: "relation.created",
    entityId: "grounded-in:stmt-1:file-1",
    summary: "grounded-in:stmt-1:file-1",
    occurredAt: "2026-12-28T10:00:00Z",
  },
  {
    seq: 11,
    id: "rel-2",
    topic: "relation.updated",
    entityId: "partOf:task-1:ms-1",
    summary: "partOf:task-1:ms-1",
    occurredAt: "2026-12-28T10:01:00Z",
  },
  {
    seq: 12,
    id: "rel-3",
    topic: "relation.deleted",
    entityId: "doc.use-case-system:uc-1:sys-1",
    summary: "doc.use-case-system:uc-1:sys-1",
    occurredAt: "2026-12-28T10:02:00Z",
  },
  {
    seq: 13,
    id: "rel-4",
    topic: "relation.created",
    entityId: "primaryActor:uc-1:actor-1",
    summary: "primaryActor:uc-1:actor-1",
    occurredAt: "2026-12-28T10:03:00Z",
  },
  {
    seq: 14,
    id: "rel-5",
    topic: "relation.created",
    entityId: "00000000-0000-4000-8000-000000000005",
    summary: "00000000-0000-4000-8000-000000000005",
    occurredAt: "2026-12-28T10:04:00Z",
    payload: { kind: "edge", relationType: "grounded-in" },
  },
  {
    seq: 15,
    id: "rel-6",
    topic: "relation.updated",
    entityId: "partOf:task-known:ms-deleted",
    summary: "partOf:task-known:ms-deleted",
    occurredAt: "2026-12-28T10:05:00Z",
    labels: { "task-known": "Задача 1" },
  },
  {
    seq: 16,
    id: "rel-7",
    topic: "relation.created",
    entityId: "unknown_rel:task-known:ms-deleted",
    summary: "unknown_rel:task-known:ms-deleted",
    occurredAt: "2026-12-28T10:06:00Z",
    labels: { "task-known": "Задача 1" },
  },
];

async function mountRelationEvents(operations: UiComponentContext["operations"]): Promise<HTMLElement> {
  let el: HTMLElement | undefined;
  await SharedReact.act(async () => {
    el = mountReactComponent(EventsView, {
      instanceId: "ev-rel-ru",
      componentId: "page.events",
      operations,
      invoke: (name) => {
        if (name === eventsListOperation.name) return Promise.resolve({ items: REL_FALLBACK_ITEMS });
        if (name === eventsCatalogOperation.name) return Promise.resolve({ items: CATALOG });
        if (name === graphOperation.show.name) return Promise.resolve({ status: "unknown" });
        return Promise.resolve({ items: [] });
      },
      signal: new AbortController().signal,
      renderBlock: () => document.createElement("div"),
      renderComponent: () => Promise.resolve(document.createElement("div")),
      component: lookup,
    });
    await flush();
  });
  assert.ok(el);
  document.body.appendChild(el);
  return el;
}

const REL_ENTITY_TYPES = [
  "statement",
  "use-case",
  "software-system",
  "role",
  "task",
  "milestone",
  "handoff",
  "technical-debt",
  "user-story",
] as const;

void test("EventsView formats relation events using canonical relation and catalog labels instead of unavailable placeholder", async () => {
  const [prior, pref, lang] = [localization(), localStorage.getItem("madarch.language"), document.documentElement.lang];
  const relOps = [...OPS, ...REL_ENTITY_TYPES.map(loadEntityOp)];
  try {
    localStorage.setItem("madarch.language", "ru");
    await bootLocalization({});
    const el = await mountRelationEvents(relOps);
    const titles = [...el.querySelectorAll('[data-testid="event-row"] td:nth-child(2) > div > div > :first-child')].map(
      (n) => n.textContent,
    );
    assert.deepEqual(titles, [
      "Связь добавлена",
      "Является частью",
      "Основано на",
      "Основной актёр",
      "Принадлежит программной системе",
      "Является частью",
      "Основано на",
    ]);
    assert.doesNotMatch(el.textContent, /Название недоступно/);
    el.remove();
  } finally {
    document.body.innerHTML = "";
    installLocalization(prior);
    document.documentElement.lang = lang;
    if (pref === null) localStorage.removeItem("madarch.language");
    else localStorage.setItem("madarch.language", pref);
  }
});

const AUTOMATION_TEST_ITEMS = [
  {
    seq: 10,
    id: "automation-queued:run-manual",
    topic: "automation.queued",
    entityType: "automation.run",
    entityId: "run-manual",
    summary: "Fill from sources",
    occurredAt: "2026-12-29T12:00:00Z",
    audit: {
      actor: { kind: "automation", id: "fill-from-sources", name: "Fill from sources" },
      via: "automation:manual",
      causedBy: { eventId: "ev-root", actor: { kind: "user", id: "local", name: "local" }, via: "web" },
      runId: "run-manual",
    },
    payload: { ruleId: "fill-from-sources" },
  },
  {
    seq: 9,
    id: "automation-queued:run-schedule",
    topic: "automation.queued",
    entityType: "automation.run",
    entityId: "run-schedule",
    summary: "Fill from sources",
    occurredAt: "2026-12-29T11:00:00Z",
    audit: {
      actor: { kind: "automation", id: "fill-from-sources", name: "Fill from sources" },
      via: "automation:schedule",
      runId: "run-schedule",
    },
    payload: { ruleId: "fill-from-sources" },
  },
];

const ruleList = { name: "automation.rule.list" };
const automationTestInvoke: UiComponentContext["invoke"] = (name) => {
  if (name === eventsListOperation.name) return Promise.resolve({ items: AUTOMATION_TEST_ITEMS });
  if (name === eventsCatalogOperation.name) {
    return Promise.resolve({
      items: [
        {
          topic: "automation.queued",
          owner: "automation-storage-postgres",
          triggerable: false,
          locales: { en: { title: "Automation queued" }, ru: { title: "Автоматизация поставлена в очередь" } },
        },
      ],
    });
  }
  if (name === ruleList.name) {
    return Promise.resolve({
      items: [
        {
          ruleId: "fill-from-sources",
          name: "Fill from sources",
          titles: { en: "Fill from sources", ru: "Заполнение из источников" },
        },
      ],
    });
  }
  return Promise.resolve({ items: [] });
};

function assertAutomationRows(
  el: HTMLElement,
  title: string,
  executor: string,
  manualCausedBy: string,
  scheduleCausedBy: string,
) {
  const rows = el.querySelectorAll('[data-testid="event-row"]');
  assert.equal(rows.length, 2);
  const [first, second] = rows;
  assert.ok(first && second);
  assert.equal(first.querySelector("td:nth-child(2) > div > div > :first-child")?.textContent, title);
  assert.equal(first.querySelector("td:nth-child(4)")?.textContent, executor);
  assert.equal(first.querySelector("td:nth-child(5)")?.textContent, manualCausedBy);
  assert.equal(second.querySelector("td:nth-child(4)")?.textContent, executor);
  assert.equal(second.querySelector("td:nth-child(5)")?.textContent, scheduleCausedBy);
}

void test("EventsView splits executor and causedBy columns with localized automation labels on RU and EN", async () => {
  const [prior, pref, lang] = [localization(), localStorage.getItem("madarch.language"), document.documentElement.lang];
  const ops = [
    ...OPS,
    { name: "automation.rule.list", owner: "automation-operations", description: "List automation rules" },
  ];
  try {
    localStorage.setItem("madarch.language", "ru");
    await bootLocalization({});
    const ruEl = await mountEvents(automationTestInvoke, ops);
    assertAutomationRows(
      ruEl,
      "Заполнение из источников",
      "Автоматизация «Заполнение из источников»",
      "Локальный владелец",
      "—",
    );
    assert.ok(!ruEl.textContent.includes("Fill from sources"));
    ruEl.remove();
    localStorage.setItem("madarch.language", "en");
    await bootLocalization({});
    const enEl = await mountEvents(automationTestInvoke, ops);
    assertAutomationRows(enEl, "Fill from sources", "Automation “Fill from sources”", "Local owner", "—");
    enEl.remove();
  } finally {
    document.body.innerHTML = "";
    installLocalization(prior);
    document.documentElement.lang = lang;
    if (pref === null) localStorage.removeItem("madarch.language");
    else localStorage.setItem("madarch.language", pref);
  }
});
