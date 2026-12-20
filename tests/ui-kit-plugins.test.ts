import "../plugins/renderer/mermaid/src/dom-init.ts";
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
import SidebarNavigation from "../plugins/nav/sidebar/src/browser.tsx";
import HomeView from "../plugins/view/home/src/browser.tsx";
import OnboardingView from "../plugins/view/onboarding/src/browser.tsx";
import CollectionView from "../plugins/view/collection/src/browser.tsx";
import ObjectPageView from "../plugins/view/object-page/src/browser.tsx";
import RelationsView from "../plugins/view/relations/src/browser.tsx";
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
  nodes: [{ componentId: "view.home", instanceId: "home-main" }],
};

const ONBOARDING_PAGE: UiPageDefinition = {
  id: "onboarding",
  defaultRoute: {
    priority: 10,
    when: { operation: "workspace.current", select: "workspace", exists: false },
  },
  nodes: [{ componentId: "view.onboarding", instanceId: "onboarding-main" }],
};

const KIT_SLOTS = [
  { slot: "page.v1", url: "/ui/0.js", pageId: "kit-demo", page: KIT_PAGE },
  { slot: "page.v1", url: "/ui/0a.js", pageId: "home", page: HOME_PAGE },
  { slot: "page.v1", url: "/ui/0b.js", pageId: "onboarding", page: ONBOARDING_PAGE },
  { slot: "component.v1", url: "/ui/1.js", componentId: "ui.table", framework: "react", render: TableComponent },
  { slot: "component.v1", url: "/ui/2.js", componentId: "ui.card", framework: "react", render: CardComponent },
  {
    slot: "component.v1",
    url: "/ui/3.js",
    componentId: "ui.filter-bar",
    framework: "react",
    render: FilterBarComponent,
  },
  {
    slot: "component.v1",
    url: "/ui/4.js",
    componentId: "ui.master-detail",
    framework: "react",
    render: MasterDetailComponent,
  },
  { slot: "component.v1", url: "/ui/5.js", componentId: "ui.charts", framework: "react", render: ChartsComponent },
  {
    slot: "component.v1",
    url: "/ui/6.js",
    componentId: "ui.reading-content",
    framework: "react",
    render: ReadingContentComponent,
  },
  {
    slot: "component.v1",
    url: "/ui/7.js",
    componentId: "ui.breadcrumb",
    framework: "react",
    render: BreadcrumbComponent,
  },
  { slot: "component.v1", url: "/ui/8.js", componentId: "ui.file-card", framework: "react", render: FileCardComponent },
  {
    slot: "component.v1",
    url: "/ui/9.js",
    componentId: "ui.log-viewer",
    framework: "react",
    render: LogViewerComponent,
  },
  {
    slot: "component.v1",
    url: "/ui/10.js",
    componentId: "nav.sidebar",
    region: "navigation",
    framework: "react",
    render: SidebarNavigation,
  },
  { slot: "component.v1", url: "/ui/11.js", componentId: "view.home", framework: "react", render: HomeView },
  {
    slot: "component.v1",
    url: "/ui/12.js",
    componentId: "view.onboarding",
    framework: "react",
    render: OnboardingView,
  },
  {
    slot: "component.v1",
    url: "/ui/13.js",
    componentId: "view.collection",
    framework: "react",
    render: CollectionView,
  },
  { slot: "component.v1", url: "/ui/14.js", componentId: "view.object", framework: "react", render: ObjectPageView },
  { slot: "component.v1", url: "/ui/15.js", componentId: "view.relations", framework: "react", render: RelationsView },
] as const;

const SAMPLE_OPS = [
  { name: "workspace.current", owner: "workspace", description: "Current" },
  {
    name: "docs.list",
    owner: "docs",
    description: "Docs",
    collection: { space: "Docs", label: "Documents", columns: ["title"] },
  },
];

const mockInvoke = (op: string) =>
  Promise.resolve(
    op === "workspace.current"
      ? { workspace: null }
      : op === "workspace.list"
        ? { workspaces: [] }
        : op === "marketplace.list"
          ? { templates: [] }
          : { items: [{ id: "1", title: "Item One" }] },
  );

void test("renders composite UI Kit plugins and independent home/onboarding page.v1 cleanly", async () => {
  const slots = loadSlots(KIT_SLOTS);
  const signal = new AbortController().signal;
  let pageEl: HTMLElement | undefined;
  let onboardEl: HTMLElement | undefined;
  let homeEl: HTMLElement | undefined;
  let navNodes: HTMLElement[] = [];
  let relEl: HTMLElement | undefined;
  await SharedReact.act(async () => {
    pageEl = await slots.renderPage("kit-demo", [], mockInvoke, signal);
    onboardEl = await slots.resolveRoutePage([""], SAMPLE_OPS, mockInvoke, signal);
    homeEl = await slots.resolveRoutePage([""], SAMPLE_OPS, () => Promise.resolve({ workspace: { id: "w1" } }), signal);
    navNodes = await slots.renderRegion("navigation", SAMPLE_OPS, mockInvoke, signal);
    const relNode = {
      componentId: "view.relations",
      instanceId: "rel-1",
      props: { outgoing: [{ id: "d1", label: "ADR-1", collection: "docs.list" }], incoming: [] },
    };
    relEl = await slots.renderComponent(relNode, SAMPLE_OPS, mockInvoke, signal);
  });
  assert.ok(pageEl && onboardEl && homeEl && relEl);
  assert.match(pageEl.textContent, /Kernel/);
  assert.match(pageEl.textContent, /Alpha detail/);
  assert.match(pageEl.textContent, /src\/index\.ts/);
  assert.match(pageEl.textContent, /Started/);
  assert.ok(pageEl.querySelector("table.ui-table"));
  assert.ok(pageEl.querySelector("nav[aria-label='Breadcrumb']"));
  assert.equal(onboardEl.dataset.pageId, "onboarding");
  assert.equal(homeEl.dataset.pageId, "home");
  assert.match(navNodes[0]?.textContent ?? "", /Documents/);
  assert.match(relEl.textContent, /ADR-1/);
});
