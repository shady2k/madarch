import "./dom.ts";
import assert from "node:assert/strict";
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
import SheetPlugin from "../plugins/ui/sheet/src/browser.tsx";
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
    ["ui.sheet", { render: SheetPlugin, framework: "react" }],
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

async function checkSheetAndFilters(el: HTMLElement) {
  assert.equal(el.querySelectorAll('[role="group"]').length, 0);
  const filters = [...el.querySelectorAll("button")].find((b) => /Фильтры/.test(b.textContent));
  assert.ok(filters);
  await SharedReact.act(() => {
    filters.click();
  });
  const groups = el.querySelectorAll('[role="group"]');
  assert.equal(groups.length, 2);
  assert.equal(groups[0]?.querySelectorAll("button").length, 8);
  assert.equal(groups[1]?.querySelectorAll("button").length, 7);
  const details = [...el.querySelectorAll("button")].find((b) => b.textContent.trim() === "Детали");
  assert.ok(details);
  details.focus();
  await SharedReact.act(() => {
    details.click();
  });
  const dialog = document.querySelector('[role="dialog"]');
  assert.ok(dialog && dialog.textContent.includes("req-1:0") && dialog.textContent.includes("depends_on"));
  const close = [...dialog.querySelectorAll("button")].find((b) => /Закрыть/.test(b.textContent));
  assert.ok(close);
  await SharedReact.act(() => {
    close.click();
  });
  assert.equal(document.querySelector('[role="dialog"]'), null);
  assert.notEqual(document.body.style.pointerEvents, "none");
  for (let i = 0; i < 20 && document.activeElement !== details; i += 1) await new Promise((r) => setTimeout(r, 0));
  assert.equal(document.activeElement, details);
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
  assert.ok(el.textContent.includes("depends on: Task Entity → Graph Core"));
  assert.ok(calls.some(([n, i]) => n === "events.list" && field(i, "search") === "cmp-entity-task"));
}

void test("EventsView renders flat day-grouped rows, localizes entity type, opens sheet, and resolves names", async () => {
  const [prior, pref, lang] = [localization(), localStorage.getItem("madarch.language"), document.documentElement.lang];
  const [calls, priorPointer] = [[] as Array<[string, unknown]>, document.body.style.pointerEvents];
  try {
    document.body.style.pointerEvents = "";
    localStorage.setItem("madarch.language", "ru");
    await bootLocalization({});
    const ruEl = await mountEvents(makeInvoke(calls, { fail: false }));
    assert.equal(ruEl.querySelectorAll("section.ui-card, details").length, 0);
    assert.equal(ruEl.querySelector('[data-testid="collection-day"]')?.textContent, fmtDay("ru"));
    const [r0, r1] = ruEl.querySelectorAll('[data-testid="event-row"] td:nth-child(2) > div > div > :first-child');
    assert.ok(r0 && r1);
    assert.equal(r0.textContent, "depends on: Task Entity → Graph Core");
    assert.equal(r1.textContent, "api:v1:beta");
    assert.ok(ruEl.textContent.includes("Компонент") && !ruEl.textContent.includes("[component]"));
    assert.ok(ruEl.textContent.includes(RAW_REL));
    assert.equal(ruEl.querySelector('[data-testid="event-row"] td:first-child')?.textContent, fmtTime("ru"));
    await checkSheetAndFilters(ruEl);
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

void test("EventsView does not cache lookup failure and retries on Refresh", async () => {
  const [failRef, calls] = [{ fail: true }, [] as Array<[string, unknown]>];
  const el = await mountEvents(makeInvoke(calls, failRef));
  assert.equal(
    el.querySelector('[data-testid="event-row"] td:nth-child(2) > div > div > :first-child')?.textContent,
    "depends on: cmp-entity-task → Graph Core",
  );
  failRef.fail = false;
  const refresh = [...el.querySelectorAll("button")].find((b) => /Refresh|Обновить/.test(b.textContent));
  assert.ok(refresh);
  await SharedReact.act(async () => {
    refresh.click();
    await flush();
  });
  assert.equal(
    el.querySelector('[data-testid="event-row"] td:nth-child(2) > div > div > :first-child')?.textContent,
    "depends on: Task Entity → Graph Core",
  );
  assert.equal(calls.filter(([n, i]) => n === "graph.show" && field(i, "id") === "cmp-entity-task").length, 2);
  el.remove();
});
