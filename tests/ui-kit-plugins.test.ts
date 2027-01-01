import { graphRow } from "../packages/contracts/graph/src/index.ts";
import { defineEntityTestOperation } from "../test-support/entity-test-operations.ts";
import { startOperations } from "../test-support/start-flow-operations.ts";
import "./dom.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import type { UiPageDefinition } from "../packages/contracts/ui/src/index.ts";
import { loadSlots } from "../plugins/interface/web/src/slots.ts";
import TableComponent from "../plugins/ui/table/src/browser.tsx";
import CardComponent from "../plugins/ui/card/src/browser.tsx";
import FilterBarComponent from "../plugins/ui/filter-bar/src/browser.tsx";
import MasterDetailComponent from "../plugins/ui/master-detail/src/browser.tsx";
import ChartsComponent from "../plugins/ui/charts/src/browser.tsx";
import ReadingContentComponent from "../plugins/ui/reading-content/src/browser.tsx";
import BreadcrumbComponent from "../plugins/ui/breadcrumb/src/browser.tsx";
import FileCardComponent from "../plugins/ui/file-card/src/browser.tsx";
import LogViewerComponent from "../plugins/ui/log-viewer/src/browser.tsx";
import BadgeComponent from "../plugins/ui/badge/src/browser.tsx";
import ButtonComponent from "../plugins/ui/button/src/browser.tsx";
import IconComponent from "../plugins/ui/icon/src/browser.tsx";
import PageHeaderComponent from "../plugins/ui/page-header/src/browser.tsx";
import SidebarNavigation from "../plugins/nav/sidebar/src/browser.tsx";
import NavigationUi from "../plugins/ui/navigation/src/browser.tsx";
import HomeView from "../plugins/page/home/src/browser.tsx";
import OnboardingView from "../plugins/page/onboarding/src/browser.tsx";
import PageObjectView from "../plugins/page/object/src/browser.tsx";
import CollectionView from "../plugins/ui/collection-view/src/browser.tsx";
import RelationsView from "../plugins/ui/relations/src/browser.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const KIT_PAGE: UiPageDefinition = {
  id: "kit-demo",
  nodes: [
    {
      componentId: "ui.breadcrumb",
      instanceId: "bc",
      props: { items: [{ label: "Home", href: "#home" }, { label: "Docs" }] },
    },
    {
      componentId: "ui.card",
      instanceId: "card",
      props: { title: "Kernel", description: "Core runtime", badge: "v2" },
    },
    {
      componentId: "ui.filter-bar",
      instanceId: "fb",
      props: { facets: [{ id: "status", label: "Status", options: ["active", "draft"] }] },
    },
    {
      componentId: "ui.table",
      instanceId: "tbl",
      props: { columns: ["name", "status"], rows: [{ id: "1", name: "Core", status: "active" }] },
    },
    {
      componentId: "ui.master-detail",
      instanceId: "md",
      props: { items: [{ id: "a", title: "Alpha", detail: "Alpha detail" }] },
    },
    {
      componentId: "ui.charts",
      instanceId: "ch",
      props: {
        title: "Counts",
        kind: "stacked",
        rows: [
          { label: "Docs", value: 3 },
          { label: "Code", value: 7 },
        ],
      },
    },
    {
      componentId: "ui.reading-content",
      instanceId: "rc",
      props: { source: "Hello reading", toc: [{ id: "s1", label: "Intro" }] },
    },
    {
      componentId: "ui.file-card",
      instanceId: "fc",
      props: { path: "src/index.ts", language: "ts", content: "export {};" },
    },
    {
      componentId: "ui.log-viewer",
      instanceId: "lv",
      props: { entries: [{ id: "l1", level: "info", source: "kernel", message: "Started" }] },
    },
  ],
};

const HOME_PAGE: UiPageDefinition = {
  id: "home",
  defaultRoute: { priority: 1 },
  nodes: [{ componentId: "page.home", instanceId: "home-main" }],
};

const ONBOARDING_PAGE: UiPageDefinition = {
  id: "onboarding",
  defaultRoute: {
    priority: 10,
    when: { operation: "workspace.current", select: "workspace", exists: false },
  },
  nodes: [{ componentId: "page.onboarding", instanceId: "onboarding-main" }],
};

const KIT_COMPONENTS = [
  ["/ui/1.js", "ui.table", TableComponent],
  ["/ui/2.js", "ui.card", CardComponent],
  ["/ui/3.js", "ui.filter-bar", FilterBarComponent],
  ["/ui/4.js", "ui.master-detail", MasterDetailComponent],
  ["/ui/5.js", "ui.charts", ChartsComponent],
  ["/ui/6.js", "ui.reading-content", ReadingContentComponent],
  ["/ui/7.js", "ui.breadcrumb", BreadcrumbComponent],
  ["/ui/8.js", "ui.file-card", FileCardComponent],
  ["/ui/9.js", "ui.log-viewer", LogViewerComponent],
  ["/ui/10.js", "nav.sidebar", SidebarNavigation],
  ["/ui/11.js", "page.home", HomeView],
  ["/ui/12.js", "page.onboarding", OnboardingView],
  ["/ui/13.js", "ui.collection-view", CollectionView],
  ["/ui/14.js", "page.object", PageObjectView],
  ["/ui/15.js", "ui.relations", RelationsView],
  ["/ui/16.js", "ui.badge", BadgeComponent],
  ["/ui/17.js", "ui.icon", IconComponent],
  ["/ui/18.js", "ui.page-header", PageHeaderComponent],
  ["/ui/19.js", "ui.button", ButtonComponent],
  ["/ui/20.js", "ui.navigation", NavigationUi],
  ["/ui/21.js", "ui.navigation-heading", NavigationUi],
  ["/ui/22.js", "ui.project-navigation", NavigationUi],
] as const;

const KIT_SLOTS = [
  { slot: "page", url: "/ui/0.js", pageId: "kit-demo", page: KIT_PAGE },
  { slot: "page", url: "/ui/0a.js", pageId: "home", page: HOME_PAGE },
  { slot: "page", url: "/ui/0b.js", pageId: "onboarding", page: ONBOARDING_PAGE },
  ...KIT_COMPONENTS.map(([url, componentId, render]) => ({
    slot: "component" as const,
    url,
    componentId,
    render,
    framework: "react" as const,
  })),
] as const;

const workspaceCurrent = defineEntityTestOperation("workspace.current", graphRow);

const SAMPLE_OPS = [
  { name: workspaceCurrent.name, owner: "workspace", description: "Current" },
  {
    name: "docs.list",
    owner: "docs",
    description: "Docs",
    collection: { space: "Docs", label: "Documents", columns: ["title"] },
  },
];

const mockInvoke = (op: string) =>
  Promise.resolve(
    op === workspaceCurrent.name
      ? { workspace: null }
      : op === startOperations.list.name
        ? { workspaces: [] }
        : op === startOperations.catalog.name
          ? { templates: [] }
          : { items: [{ id: "1", title: "Item One" }] },
  );

void test("renders composite UI Kit plugins and independent home/onboarding page cleanly", async () => {
  const slots = loadSlots(KIT_SLOTS.map((slot) => ({ ...slot, version: "1.0.0" })));
  const signal = new AbortController().signal;
  let pageEl: HTMLElement | undefined;
  let onboardEl: HTMLElement | undefined;
  let homeEl: HTMLElement | undefined;
  let navEl: HTMLElement | undefined;
  let relEl: HTMLElement | undefined;
  await SharedReact.act(async () => {
    pageEl = await slots.renderPage("kit-demo", [], mockInvoke, signal);
    onboardEl = await slots.resolveRoutePage([""], SAMPLE_OPS, mockInvoke, signal);
    homeEl = await slots.resolveRoutePage([""], SAMPLE_OPS, () => Promise.resolve({ workspace: { id: "w1" } }), signal);
    navEl = await slots.renderComponent(
      { componentId: "nav.sidebar", instanceId: "nav-1" },
      SAMPLE_OPS,
      mockInvoke,
      signal,
    );
    const relNode = {
      componentId: "ui.relations",
      instanceId: "rel-1",
      props: { outgoing: [{ id: "d1", label: "ADR-1", collection: "docs.list" }], incoming: [] },
    };
    relEl = await slots.renderComponent(relNode, SAMPLE_OPS, mockInvoke, signal);
  });
  assert.ok(pageEl && onboardEl && homeEl && navEl && relEl);
  assert.match(pageEl.textContent, /Kernel/);
  assert.match(pageEl.textContent, /Alpha detail/);
  assert.match(pageEl.textContent, /src\/index\.ts/);
  assert.match(pageEl.textContent, /Started/);
  assert.ok(pageEl.querySelector("table.ui-table"));
  assert.ok(pageEl.querySelector("nav[aria-label='Breadcrumb']"));
  assert.equal(onboardEl.dataset.pageId, "onboarding");
  assert.equal(homeEl.dataset.pageId, "home");
  assert.match(navEl.textContent, /Documents/);
  assert.match(relEl.textContent, /ADR-1/);
});

function assertStripMatchesLegend(root: HTMLElement, name: string, widthToken: string): void {
  const strip = root.querySelector<HTMLElement>(`[data-part='strip'][data-segment='${name}']`);
  const swatch = root.querySelector<HTMLElement>(
    `[data-part='legend-item'][data-segment='${name}'] [data-part='legend-swatch']`,
  );
  assert.ok(strip && swatch);
  assert.ok(strip.className.includes(widthToken), `expected ${widthToken} on ${name}, got ${strip.className}`);
  const bg = (el: HTMLElement) => el.className.split(/\s+/).find((c) => c.startsWith("bg-"));
  assert.equal(bg(strip), bg(swatch));
}

void test("stacked chart preserves proportional widths and category colors for 0/1/99% shares", async () => {
  const slots = loadSlots(KIT_SLOTS.map((slot) => ({ ...slot, version: "1.0.0" })));
  const rows = [
    { label: "Empty", value: 0 },
    { label: "Tiny", value: 1 },
    { label: "Main", value: 99 },
  ];
  let chartEl: HTMLElement | undefined;
  await SharedReact.act(async () => {
    chartEl = await slots.renderComponent(
      { componentId: "ui.charts", instanceId: "ch-skewed", props: { title: "Skewed", kind: "stacked", rows } },
      [],
      mockInvoke,
      new AbortController().signal,
    );
  });
  assert.ok(chartEl);
  const strips = [...chartEl.querySelectorAll<HTMLElement>("[data-part='strip']")];
  assert.deepEqual(
    strips.map((el) => el.dataset.segment),
    ["Tiny", "Main"],
  );
  assertStripMatchesLegend(chartEl, "Tiny", "w-[1%]");
  assertStripMatchesLegend(chartEl, "Main", "w-[99%]");
});
