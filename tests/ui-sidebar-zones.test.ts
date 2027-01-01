import { graphOperation } from "../packages/contracts/graph/src/operations.ts";
import "./dom.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { OperationDescriptor } from "../packages/contracts/operations/src/index.ts";
import type { UiComponentContext } from "../packages/contracts/ui/src/index.ts";
import { loadSlots } from "../plugins/interface/web/src/slots.ts";
import SidebarPlugin from "../plugins/nav/sidebar/src/browser.tsx";
import NavigationUi from "../plugins/ui/navigation/src/browser.tsx";
import BadgePlugin from "../plugins/ui/badge/src/browser.tsx";
import ButtonPlugin from "../plugins/ui/button/src/browser.tsx";
import ChoiceMenuPlugin from "../plugins/ui/choice-menu/src/browser.tsx";
import IconPlugin from "../plugins/ui/icon/src/browser.tsx";
import InputPlugin from "../plugins/ui/input/src/browser.tsx";
import SearchPlugin from "../plugins/ui/search/src/browser.tsx";
import SheetPlugin from "../plugins/ui/sheet/src/browser.tsx";
import ShellPlugin from "../plugins/ui/shell/src/browser.tsx";
import SpaceSwitcherPlugin from "../plugins/ui/space-switcher/src/browser.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const OPS: OperationDescriptor[] = [
  {
    name: "task.list",
    owner: "task",
    description: "Tasks",
    collection: { space: "Entities", label: "Tasks", columns: ["title"] },
  },
  {
    name: "requirement.list",
    owner: "req",
    description: "Requirements",
    collection: { space: "Entities", label: "Requirements", columns: ["title"] },
  },
  {
    name: "service.list",
    owner: "service",
    description: "Services",
    collection: { space: "Architecture", label: "Services", columns: ["title"] },
  },
  { name: "events.list", owner: "events", description: "Events" },
  { name: "automation.rule.list", owner: "auto", description: "Automations" },
  { name: "graph.counts", owner: "graph", description: "Counts" },
  {
    name: "fixture-query.list",
    owner: "fixture-query",
    description: "Queries",
    entityKind: "fixture.query",
    collection: { space: "Internal", label: "Queries", columns: ["title"] },
  },
  {
    name: "fixture-query.rows",
    owner: "fixture-query",
    description: "Rows",
    entityKind: "fixture.query",
    objectRole: "rows",
  },
];

const PAGES: NonNullable<UiComponentContext["pages"]> = [
  {
    pageId: "catalog",
    href: "#catalog",
    page: {
      id: "catalog",
      title: "Catalog",
      route: { prefix: "catalog" },
      nav: { icon: "layout-grid", section: "top" },
      nodes: [],
    },
  },
  {
    pageId: "glossary",
    href: "#glossary",
    page: {
      id: "glossary",
      title: "Glossary",
      route: { prefix: "glossary" },
      nav: { icon: "book-open", section: "top" },
      nodes: [],
    },
  },
  {
    pageId: "automations",
    href: "#automations",
    page: {
      id: "automations",
      title: "Automations",
      route: { prefix: "automations" },
      nav: { icon: "activity", section: "bottom", anyOperation: ["automation.rule.list"] },
      nodes: [],
    },
  },
  {
    pageId: "events",
    href: "#events",
    page: {
      id: "events",
      title: "Events",
      route: { prefix: "events" },
      nav: { icon: "activity", section: "bottom", anyOperation: ["events.list"] },
      nodes: [],
    },
  },
  {
    pageId: "settings",
    href: "#settings",
    page: {
      id: "settings",
      title: "Settings",
      route: { prefix: "settings" },
      nav: { icon: "settings", section: "bottom" },
      nodes: [],
    },
  },
];

function makeSlots() {
  const react = { slot: "component", version: "1.0.0", framework: "react" } as const;
  return loadSlots([
    { ...react, url: "/ui/0.js", componentId: "ui.shell", render: ShellPlugin },
    { ...react, url: "/ui/1.js", componentId: "ui.button", render: ButtonPlugin },
    { ...react, url: "/ui/2.js", componentId: "ui.badge", render: BadgePlugin },
    { ...react, url: "/ui/3.js", componentId: "ui.input", render: InputPlugin },
    { ...react, url: "/ui/4.js", componentId: "ui.icon", render: IconPlugin },
    { ...react, url: "/ui/5.js", componentId: "ui.search", render: SearchPlugin },
    { ...react, url: "/ui/6.js", componentId: "ui.space-switcher", render: SpaceSwitcherPlugin },
    { ...react, url: "/ui/7.js", componentId: "nav.sidebar", render: SidebarPlugin },
    { ...react, url: "/ui/navigation.js", componentId: "ui.navigation", render: NavigationUi },
    { ...react, url: "/ui/navigation-heading.js", componentId: "ui.navigation-heading", render: NavigationUi },
    { ...react, url: "/ui/project-navigation.js", componentId: "ui.project-navigation", render: NavigationUi },
    { ...react, url: "/ui/8.js", componentId: "ui.sheet", render: SheetPlugin },
    { ...react, url: "/ui/9.js", componentId: "ui.choice-menu", render: ChoiceMenuPlugin },
  ]);
}

function assertZones(sidebar: Element | null): void {
  assert.ok(sidebar);
  assert.match(sidebar.className, /\bh-full\b/);
  assert.match(sidebar.className, /\bmin-h-0\b/);
  assert.match(sidebar.className, /\boverflow-hidden\b/);

  const top = sidebar.querySelector('.nav-top-group[data-section="top"]');
  const middle = sidebar.querySelector('.nav-scroll-groups[data-section="groups"]');
  const bottom = sidebar.querySelector('.nav-bottom-group[data-section="bottom"]');
  assert.ok(top && middle && bottom);

  assert.match(top.className, /\bshrink-0\b/);
  assert.deepEqual(
    [...top.querySelectorAll("a")].map((a) => a.getAttribute("href")),
    ["#", "#catalog", "#glossary"],
  );
  assert.equal(top.querySelectorAll("section[data-space]").length, 0);

  assert.match(middle.className, /\bmin-h-0\b/);
  assert.match(middle.className, /\bflex-1\b/);
  assert.match(middle.className, /\boverflow-y-auto\b/);
  assert.ok(middle.querySelectorAll("section[data-space]").length >= 2);
  for (const href of ["#", "#catalog", "#glossary", "#automations", "#events", "#settings"]) {
    assert.equal(middle.querySelector(`a[href="${href}"]`), null);
  }

  assert.match(bottom.className, /\bshrink-0\b/);
  assert.deepEqual(
    [...bottom.querySelectorAll("a")].map((a) => a.getAttribute("href")),
    ["#automations", "#events", "#settings"],
  );
}

function invokeSidebarFixture(op: string) {
  return Promise.resolve(
    op === graphOperation.counts.name
      ? { "task.list": 2, "service.list": 1 }
      : {
          items: ["task.list", "service.list"].map((name) => ({ id: name, sourceOperation: name })),
        },
  );
}

void test("shell desktop and mobile nav lock outer scroll and pin all 6 sidebar links around scrollable groups", async () => {
  const slots = makeSlots();
  let el: HTMLElement | undefined;
  await SharedReact.act(async () => {
    el = await slots.renderComponent(
      { componentId: "ui.shell", instanceId: "sh-zones" },
      OPS,
      invokeSidebarFixture,
      new AbortController().signal,
      { pages: PAGES },
    );
    await new Promise((r) => setTimeout(r, 15));
  });
  assert.ok(el);
  const desktopNav = el.querySelector("aside#app-nav nav");
  assert.ok(desktopNav);
  assert.match(desktopNav.className, /\boverflow-hidden\b/);
  assert.doesNotMatch(desktopNav.className, /\boverflow-y-auto\b/);
  assertZones(desktopNav.querySelector(".ui-sidebar"));

  const openBtn = el.querySelector<HTMLButtonElement>('[data-testid="phone-menu"]');
  assert.ok(openBtn);
  await SharedReact.act(async () => {
    openBtn.click();
    await new Promise((r) => setTimeout(r, 15));
  });
  const drawer = document.body.querySelector(".sheet-drawer");
  assert.ok(drawer);
  assert.ok(drawer.classList.contains("sheet-body-fixed"));
  const sheetBody = drawer.querySelector("nav")?.parentElement;
  assert.ok(sheetBody);
  assert.match(sheetBody.className, /\boverflow-hidden\b/);
  assert.doesNotMatch(sheetBody.className, /\boverflow-y-auto\b/);
  const mobileNav = drawer.querySelector("nav");
  assert.ok(mobileNav);
  assert.match(mobileNav.className, /\boverflow-hidden\b/);
  assert.doesNotMatch(mobileNav.className, /\boverflow-y-auto\b/);
  assertZones(mobileNav.querySelector(".ui-sidebar"));
  document.body.innerHTML = "";
});

void test("ui.sheet keeps overflow-y-auto by default and opts into overflow-hidden with sheet-body-fixed", async () => {
  const slots = makeSlots();
  const renderSheet = async (className?: string) => {
    const props = { open: true, title: "Test", ...(className ? { className } : {}) };
    await SharedReact.act(async () => {
      await slots.renderComponent(
        { componentId: "ui.sheet", instanceId: `sheet-${className ?? "default"}`, props },
        [],
        () => Promise.resolve({}),
        new AbortController().signal,
      );
      await new Promise((r) => setTimeout(r, 10));
    });
    const drawer = document.body.querySelector(".sheet-drawer");
    const body = drawer?.lastElementChild ?? null;
    document.body.innerHTML = "";
    return body?.className ?? "";
  };

  assert.match(await renderSheet(), /\boverflow-y-auto\b/);
  assert.match(await renderSheet("sheet-body-fixed w-[260px]"), /\boverflow-hidden\b/);
  assert.doesNotMatch(await renderSheet("sheet-body-fixed w-[260px]"), /\boverflow-y-auto\b/);
});
