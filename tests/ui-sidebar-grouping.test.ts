import { defineEntityTestOperation } from "../test-support/entity-test-operations.ts";
import { graphRow } from "../packages/contracts/graph/src/index.ts";
import { graphOperation } from "../packages/contracts/graph/src/operations.ts";
import type { UiComponentContext, UiSidebarProps } from "../packages/contracts/ui/src/index.ts";
import "./dom.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { installLocalization, localization } from "../packages/contracts/i18n/src/index.ts";
import type { OperationDescriptor } from "../packages/contracts/operations/src/index.ts";
import { loadSlots } from "../plugins/interface/web/src/slots.ts";
import { PRODUCT_MANAGEMENT_PRESET as PM } from "../plugins/preset/product-management/src/index.ts";
import SidebarPlugin from "../plugins/nav/sidebar/src/browser.tsx";
import NavigationUi from "../plugins/ui/navigation/src/browser.tsx";
import { bootLocalization } from "../plugins/platform/i18n/src/browser.ts";
import BadgePlugin from "../plugins/ui/badge/src/browser.tsx";
import ButtonPlugin from "../plugins/ui/button/src/browser.tsx";
import IconPlugin from "../plugins/ui/icon/src/browser.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const unroutedList = defineEntityTestOperation("unrouted.list", graphRow);

const makeOp = (name: string, space: string, label: string): OperationDescriptor => ({
  name,
  owner: name.split(".")[0] ?? name,
  description: label,
  collection: { space, label, columns: ["title"] },
});

const pairs = (spec: string) => spec.split(",").map((row) => row.split(":") as [string, string]);
const SAMPLE_ENTITIES = pairs(
  "host.list:Хосты,database.list:Базы данных,file.list:Файлы,component.list:Компоненты,person.list:Люди,adr.list:ADR,requirement.list:Требования,task.list:Задачи,milestone.list:Вехи,custom-widget.list:Виджеты",
);
const RU_ORDER = [
  ["area:tasks", "Задачи"],
  ["area:requirements", "Требования"],
  ["area:rnd", "НИОКР"],
  ["area:organization", "Организация"],
  ["area:architecture", "Архитектура"],
  ["area:code", "Код"],
  ["area:data", "Данные"],
  ["area:infrastructure", "Инфраструктура"],
] as const;
const EN_ORDER = [
  ["area:tasks", "Tasks"],
  ["area:rnd", "R&D"],
  ["area:architecture", "Architecture"],
] as const;

function makeSlots() {
  const react = { slot: "component", version: "1.0.0", framework: "react" } as const;
  return loadSlots([
    { ...react, url: "/ui/1.js", componentId: "ui.button", render: ButtonPlugin },
    { ...react, url: "/ui/2.js", componentId: "ui.badge", render: BadgePlugin },
    { ...react, url: "/ui/3.js", componentId: "ui.icon", render: IconPlugin },
    { ...react, url: "/ui/4.js", componentId: "nav.sidebar", render: SidebarPlugin },
    { ...react, url: "/ui/navigation.js", componentId: "ui.navigation", render: NavigationUi },
    { ...react, url: "/ui/navigation-heading.js", componentId: "ui.navigation-heading", render: NavigationUi },
    { ...react, url: "/ui/project-navigation.js", componentId: "ui.project-navigation", render: NavigationUi },
  ]);
}

const catalogPages = (catalog = PM.views.catalog) => [
  {
    pageId: "catalog",
    href: "#catalog",
    page: {
      id: "catalog",
      route: { prefix: "catalog" },
      nodes: [{ componentId: "page.catalog", instanceId: "c", props: { catalog } }],
    },
  },
];

function routeFixture(ops: readonly OperationDescriptor[], counts: Readonly<Record<string, number>>) {
  const queryList = { ...makeOp("fixture-query.list", "Internal", "Queries"), entityKind: "fixture.query" };
  const queryRows = {
    name: "fixture-query.rows",
    owner: "fixture-query",
    description: "Rows",
    entityKind: "fixture.query",
    objectRole: "rows",
  } as const;
  const allOps = [
    ...ops,
    queryList,
    queryRows,
    { name: graphOperation.counts.name, owner: "graph", description: "Counts" },
  ];
  const items = ops
    .filter(({ name }) => name !== unroutedList.name)
    .map(({ name }) => ({ id: name, sourceOperation: name }));
  const invoke = (op: string) => Promise.resolve(op === graphOperation.counts.name ? counts : { items });
  return { allOps, invoke };
}

async function mountSidebar(
  ops: readonly OperationDescriptor[],
  lang: "ru" | "en",
  props: UiSidebarProps = {},
  counts: Readonly<Record<string, number>> = Object.fromEntries(ops.map((op) => [op.name, 1])),
  pages: NonNullable<UiComponentContext["pages"]> = catalogPages(),
) {
  const prev = localization();
  const prevLang = document.documentElement.lang;
  const prevStored = localStorage.getItem("madarch.language");
  localStorage.setItem("madarch.language", lang);
  await bootLocalization({});
  document.documentElement.lang = lang;
  const slots = makeSlots();
  const { allOps, invoke } = routeFixture(ops, counts);
  let el: HTMLElement | undefined;
  await SharedReact.act(async () => {
    el = await slots.renderComponent(
      { componentId: "nav.sidebar", instanceId: "nav-group-test", props: { ...props } },
      allOps,
      invoke,
      new AbortController().signal,
      { pages },
    );
    await new Promise((r) => setTimeout(r, 10));
  });
  assert.ok(el);
  return {
    el,
    restore() {
      if (prevStored === null) localStorage.removeItem("madarch.language");
      else localStorage.setItem("madarch.language", prevStored);
      installLocalization(prev);
      document.documentElement.lang = prevLang;
    },
  };
}

function readSections(root: HTMLElement) {
  return [...root.querySelectorAll("section[data-space]")].map((sec) => ({
    key: sec.getAttribute("data-space"),
    label: sec.querySelector("button.nav-group")?.textContent.trim(),
    items: [...sec.querySelectorAll("a.nav-link")].map((a) => a.getAttribute("href")),
  }));
}

const RU_COUNTS: Readonly<Record<string, number>> = Object.fromEntries(
  (
    [
      ["task", 3],
      ["milestone", 0],
      ["custom-widget", 0],
      ["requirement", 4],
      ["adr", 2],
      ["person", 1],
      ["component", 2],
      ["file", 9],
      ["database", 1],
      ["host", 2],
    ] as const
  ).map(([k, v]) => [`${k}.list`, v]),
);
const RU_FACETS = pairs(
  "requirements:key,architecture:arch,code:code,data:code,tasks:proc,rnd:key,organization:proc,infrastructure:arch",
).map(([k, f]) => [`area:${k}`, f] as const);

void test("nav.sidebar groups Russian entities by area instead of Entities", async () => {
  const ops = SAMPLE_ENTITIES.map(([name, label]) => makeOp(name, "Сущности", label));
  const mounted = await mountSidebar(ops, "ru", {}, RU_COUNTS);
  try {
    const sections = readSections(mounted.el);
    assert.deepEqual(
      sections.map((s) => [s.key, s.label]),
      RU_ORDER.map(([k, l]) => [k, l]),
    );
    assert.equal(mounted.el.textContent.includes("Сущности"), false);
    assert.equal(mounted.el.textContent.includes("ENTITIES"), false);
    assert.equal(mounted.el.textContent.includes("Tasks"), false);
    const taskSection = mounted.el.querySelector('section[data-space="area:tasks"]');
    const taskLinks = [...(taskSection?.querySelectorAll("a.nav-link") ?? [])].map((a) =>
      a.querySelector("span")?.textContent.trim(),
    );
    assert.deepEqual(taskLinks, ["Задачи"]);
    const facet = (key: string) =>
      mounted.el.querySelector(`section[data-space="${key}"] .nav-count`)?.getAttribute("data-variant");
    for (const [area, expected] of RU_FACETS) assert.equal(facet(area), expected);
  } finally {
    mounted.restore();
  }
});

void test("nav.sidebar groups English entities, omits empty areas, and toggles independently", async () => {
  const ops = [
    makeOp("task.list", "Entities", "Tasks"),
    makeOp("adr.list", "Entities", "ADRs"),
    makeOp("software-system.list", "Entities", "Software systems"),
    makeOp("state-event.list", "Entities", "State events"),
  ];
  const mounted = await mountSidebar(ops, "en", {}, { "task.list": 1, "adr.list": 1, "state-event.list": 1 });
  try {
    const sections = readSections(mounted.el);
    assert.deepEqual(
      sections.map((s) => [s.key, s.label]),
      EN_ORDER.map(([k, l]) => [k, l]),
    );
    assert.equal(mounted.el.textContent.includes("Entities"), false);
    assert.ok(
      sections.find(({ key }) => key === "area:architecture")?.items.includes("#object/fixture.query/state-event.list"),
    );
    const btn = mounted.el.querySelector<HTMLButtonElement>('section[data-space="area:tasks"] button.nav-group');
    const list = mounted.el.querySelector<HTMLUListElement>('section[data-space="area:tasks"] ul');
    const rndList = mounted.el.querySelector<HTMLUListElement>('section[data-space="area:rnd"] ul');
    assert.ok(btn && list && rndList);
    assert.equal(list.hidden, false);
    await SharedReact.act(() => {
      btn.click();
    });
    assert.equal(btn.getAttribute("aria-expanded"), "false");
    assert.equal(list.hidden, true);
    assert.equal(rndList.hidden, false);
  } finally {
    mounted.restore();
  }
});

async function assertSelected(
  ops: readonly OperationDescriptor[],
  selectedSpace: string | undefined,
  expected: readonly (readonly [string, string, readonly string[]])[],
) {
  const mounted = await mountSidebar(ops, "ru", selectedSpace ? { selectedSpace } : {});
  try {
    const sections = readSections(mounted.el).map((s) => [s.key ?? "", s.label ?? "", s.items] as const);
    assert.deepEqual(sections, expected);
  } finally {
    mounted.restore();
  }
}

void test("nav.sidebar keeps custom spaces distinct from colliding area keys", async () => {
  const fileOp = makeOp("file.list", "Entities", "Files");
  const customOp = makeOp("custom-code.list", "code", "Snippets");
  const all = [
    ["area:code", "Код", ["#object/fixture.query/file.list"]],
    ["space:code", "code", ["#object/fixture.query/custom-code.list"]],
  ] as const;
  await assertSelected([customOp, fileOp], undefined, all);
  await assertSelected([fileOp, customOp], undefined, all);
  await assertSelected([fileOp, customOp], "code", [
    ["space:code", "code", ["#object/fixture.query/custom-code.list"]],
  ]);
  await assertSelected([fileOp, customOp], "area:code", [["area:code", "Код", ["#object/fixture.query/file.list"]]]);
  await assertSelected([fileOp, customOp], "Entities", [["area:code", "Код", ["#object/fixture.query/file.list"]]]);
  const mixed = [
    makeOp("task.list", "Сущности", "Задачи"),
    makeOp("fixture-entities.list", "Core", "Entities"),
    makeOp("docs.list", "Docs", "Guides"),
  ];
  await assertSelected(mixed, "Сущности", [["area:tasks", "Задачи", ["#object/fixture.query/task.list"]]]);
  await assertSelected(mixed, "Core", [["space:Core", "Core", ["#object/fixture.query/fixture-entities.list"]]]);
  await assertSelected(mixed, "tasks", [["area:tasks", "Задачи", ["#object/fixture.query/task.list"]]]);
  const p = PM.views.catalog.presentation;
  const custom = catalogPages({
    ...PM.views.catalog,
    presentation: { ...p, locales: { ...p.locales, ru: { ...p.locales.ru, "catalog-area-rnd": "Исследования" } } },
  });
  const ov = await mountSidebar([makeOp("adr.list", "Сущности", "ADR")], "ru", {}, { "adr.list": 1 }, custom);
  try {
    assert.deepEqual(
      readSections(ov.el).map((s) => [s.key, s.label]),
      [["area:rnd", "Исследования"]],
    );
  } finally {
    ov.restore();
  }
});

void test("nav.sidebar hides zero page count badge on top page links", async () => {
  const ops = [makeOp("doc.list", "Docs", "Documents")];
  const pages = [
    {
      pageId: "docs",
      href: "#docs",
      page: {
        id: "docs",
        title: "Documents",
        route: { prefix: "docs" },
        nav: { icon: "file-text", section: "top" as const },
        nodes: [
          {
            componentId: "view.docs",
            instanceId: "docs-view",
            props: { catalog: { collections: { "doc.list": { navigation: { pageId: "docs" } } } } },
          },
        ],
      },
    },
  ];
  const zero = await mountSidebar(ops, "en", {}, { "doc.list": 0 }, pages);
  try {
    const link = zero.el.querySelector('a[href="#docs"]');
    assert.ok(link);
    assert.equal(link.querySelector(".nav-count"), null);
  } finally {
    zero.restore();
  }
  const positive = await mountSidebar(ops, "en", {}, { "doc.list": 2 }, pages);
  try {
    const link = positive.el.querySelector('a[href="#docs"]');
    assert.ok(link);
    assert.equal(link.querySelector(".nav-count")?.textContent, "2");
  } finally {
    positive.restore();
  }
});

void test("an explicitly pinned zero-count type stays visible without a badge", async () => {
  const key = "madarch.sidebar.pins";
  localStorage.setItem(key, JSON.stringify(["milestone.list", "unrouted.list"]));
  const mounted = await mountSidebar(
    [makeOp("milestone.list", "Entities", "Milestones"), makeOp(unroutedList.name, "Internal", "Unrouted")],
    "en",
    {},
    { "milestone.list": 0, "unrouted.list": 2 },
  );
  try {
    const row = mounted.el.querySelector("section[data-space] a.nav-link");
    assert.equal(row?.textContent.trim(), "Milestones");
    assert.equal(row.querySelector(".nav-count"), null);
    assert.equal(mounted.el.querySelector('section[data-space="space:Internal"]'), null);
    assert.equal(mounted.el.querySelectorAll("section[data-space] a.nav-link").length, 1);
  } finally {
    localStorage.removeItem(key);
    mounted.restore();
  }
});
