import "./dom.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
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
import TableView from "../plugins/ui/table/src/browser.tsx";
import IconPlugin from "../plugins/ui/icon/src/browser.tsx";
import InputPlugin from "../plugins/ui/input/src/browser.tsx";
import PageHeaderPlugin from "../plugins/ui/page-header/src/browser.tsx";
import Disclosure from "../plugins/ui/disclosure/src/browser.tsx";
import Form from "../plugins/ui/form/src/browser.tsx";
import SkeletonPlugin from "../plugins/ui/skeleton/src/browser.tsx";
import EventsView from "../plugins/page/logs/src/events.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type InputProps = NonNullable<Parameters<typeof InputPlugin>[0]["props"]>;
const InputRow = (p: Parameters<typeof InputPlugin>[0]) => {
  const { onChange, ...rest } = (p.props ?? {}) as Record<string, unknown>;
  return InputPlugin({ ...p, props: { ...rest, onInput: onChange } as InputProps });
};
const lookup = createComponentLookup(
  new Map([
    ["ui.alert", { render: AlertPlugin, framework: "react" }],
    ["ui.badge", { render: BadgePlugin, framework: "react" }],
    ["ui.button", { render: ButtonPlugin, framework: "react" }],
    ["ui.filter-bar", { render: FilterBarPlugin, framework: "react" }],
    ["ui.collection-view", { render: CollectionView, framework: "react" }],
    ["ui.table", { render: TableView, framework: "react" }],
    ["ui.icon", { render: IconPlugin, framework: "react" }],
    ["ui.input", { render: InputRow, framework: "react" }],
    ["ui.page-header", { render: PageHeaderPlugin, framework: "react" }],
    ["ui.disclosure", { render: Disclosure, framework: "react" }],
    ["ui.field-label", { render: Form, framework: "react" }],
    ["ui.skeleton", { render: SkeletonPlugin, framework: "react" }],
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
async function mountEvents(invoke: UiComponentContext["invoke"]): Promise<HTMLElement> {
  let el: HTMLElement | undefined;
  await SharedReact.act(async () => {
    el = mountReactComponent(EventsView, {
      instanceId: "ev-format",
      componentId: "page.events",
      operations: OPS,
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

const field = (input: unknown, key: "search" | "id") => {
  const v = (input as Record<string, unknown> | undefined)?.[key];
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
  (calls: Array<[string, unknown]>, failRef: { fail: boolean }): UiComponentContext["invoke"] =>
  (name, input) => {
    calls.push([name, input]);
    if (name === "events.list") return Promise.resolve({ items: filterEvents(field(input, "search")) });
    if (name === "events.catalog") return Promise.resolve({ items: CATALOG });
    if (name === "graph.show") {
      const id = field(input, "id");
      if (failRef.fail && id === "cmp-entity-task") return Promise.reject(new Error("transient"));
      const title = NODES[id];
      return Promise.resolve(title ? { status: "found", id, title } : { status: "unknown" });
    }
    return Promise.resolve({ items: [] });
  };

const fmtTime = (lang: string) =>
  new Intl.DateTimeFormat(lang, { timeStyle: "short" }).format(new Date(REL_EVENT.occurredAt));
const fmtDay = (lang: string) =>
  new Intl.DateTimeFormat(lang, { dateStyle: "long" }).format(new Date(REL_EVENT.occurredAt));

function checkLinksAndFilters(el: HTMLElement) {
  assert.ok(el.querySelector("details:not([open])"));
  assert.ok(el.querySelector('[data-testid="event-row"] a[href="#events/req-1%3A0"]'));
  assert.ok(!el.querySelector('[role="dialog"]'));
}

async function checkSearch(el: HTMLElement, calls: Array<[string, unknown]>) {
  const input = el.querySelector<HTMLInputElement>("input");
  assert.ok(input);
  assert.equal(input.placeholder, "Найти событие…");
  await SharedReact.act(async () => {
    input.value = "Task Entity";
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
    await flush();
  });
  assert.equal(el.querySelectorAll('[data-testid="event-row"]').length, 1);
  assert.ok(el.textContent.includes("Task Entity → Graph Core"));
  assert.ok(calls.some(([n, i]) => n === "events.list" && field(i, "search") === "cmp-entity-task"));
}

void test("EventsView renders flat day-grouped rows, localizes entity type, links to details and resolves names", async () => {
  const [prior, pref, lang] = [localization(), localStorage.getItem("madarch.language"), document.documentElement.lang];
  const [calls, priorPointer] = [[] as Array<[string, unknown]>, document.body.style.pointerEvents];
  try {
    document.body.style.pointerEvents = "";
    localStorage.setItem("madarch.language", "ru");
    await bootLocalization({});
    const ruEl = await mountEvents(makeInvoke(calls, { fail: false }));
    assert.equal(ruEl.querySelectorAll("section.ui-card").length, 0);
    assert.equal(ruEl.querySelector('[data-testid="collection-day"]')?.textContent, fmtDay("ru"));
    const [r0, r1] = ruEl.querySelectorAll('[data-testid="event-row"] td:nth-child(2) > div > div > :first-child');
    assert.ok(r0 && r1);
    assert.equal(r0.textContent, "Task Entity → Graph Core");
    assert.equal(r1.textContent, "api:v1:beta");
    assert.ok(ruEl.textContent.includes("Компонент") && !ruEl.textContent.includes("[component]"));
    assert.ok(!ruEl.textContent.includes(RAW_REL));
    assert.equal(ruEl.querySelector('[data-testid="event-row"] td:first-child')?.textContent, fmtTime("ru"));
    checkLinksAndFilters(ruEl);
    await checkSearch(ruEl, calls);
    localStorage.setItem("madarch.language", "en");
    await bootLocalization({});
    const enEl = await mountEvents(makeInvoke([], { fail: false }));
    assert.equal(enEl.querySelector('[data-testid="collection-day"]')?.textContent, fmtDay("en"));
    assert.equal(enEl.querySelector('[data-testid="event-row"] td:first-child')?.textContent, fmtTime("en"));
    assert.ok(enEl.textContent.includes("Component"));
  } finally {
    document.body.style.pointerEvents = priorPointer;
    document.body.innerHTML = "";
    installLocalization(prior);
    document.documentElement.lang = lang;
    if (pref === null) localStorage.removeItem("madarch.language");
    else localStorage.setItem("madarch.language", pref);
  }
});

void test("EventsView retries name lookup after the page is reloaded", async () => {
  const [failRef, calls] = [{ fail: true }, [] as Array<[string, unknown]>];
  const el = await mountEvents(makeInvoke(calls, failRef));
  assert.match(el.textContent, /Label unavailable → Graph Core/);
  el.remove();
  failRef.fail = false;
  const reloaded = await mountEvents(makeInvoke(calls, failRef));
  assert.match(reloaded.textContent, /Task Entity → Graph Core/);
  assert.equal(calls.filter(([n, i]) => n === "graph.show" && field(i, "id") === "cmp-entity-task").length, 2);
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
    entityId: "01a2beb7-93cf-7cb9-a5d5-c954f130246c",
    summary: "01a2beb7-93cf-7cb9-a5d5-c954f130246c",
    occurredAt: "2026-12-28T10:04:00Z",
    payload: { kind: "edge", relationType: "grounded-in" },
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
        if (name === "events.list") return Promise.resolve({ items: REL_FALLBACK_ITEMS });
        if (name === "events.catalog") return Promise.resolve({ items: CATALOG });
        if (name === "graph.show") return Promise.resolve({ status: "unknown" });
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

void test("EventsView formats relation events using canonical relation and catalog labels instead of unavailable placeholder", async () => {
  const [prior, pref, lang] = [localization(), localStorage.getItem("madarch.language"), document.documentElement.lang];
  const relOps = [...OPS, ...["statement", "use-case", "software-system", "task", "milestone"].map(loadEntityOp)];
  try {
    localStorage.setItem("madarch.language", "ru");
    await bootLocalization({});
    const el = await mountRelationEvents(relOps);
    const titles = [...el.querySelectorAll('[data-testid="event-row"] td:nth-child(2) > div > div > :first-child')].map(
      (n) => n.textContent,
    );
    assert.deepEqual(titles, [
      "Основано на",
      "Является частью",
      "Принадлежит программной системе",
      "Связь добавлена",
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
