import "./dom.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  UiComponentContext,
  UiNavigationHeadingProps,
  UiNavigationProps,
  UiProjectNavigationProps,
  UiReactComponent,
} from "../packages/contracts/ui/src/index.ts";
import { __modules } from "../plugins/interface/web/src/platform-runtime.ts";
import { createComponentLookup, UiRuntimeContext } from "../plugins/interface/web/src/react-registry.tsx";
import BadgeComponent from "../plugins/ui/badge/src/browser.tsx";
import ButtonComponent from "../plugins/ui/button/src/browser.tsx";
import IconComponent from "../plugins/ui/icon/src/browser.tsx";
import NavigationUi from "../plugins/ui/navigation/src/browser.tsx";
import SidebarNavigation from "../plugins/nav/sidebar/src/browser.tsx";
import SettingsSidebar from "../plugins/page/settings/src/sidebar.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { createRoot } = __modules["react-dom/client"] as {
  readonly createRoot: (el: Element) => { render(node: unknown): void; unmount(): void };
};
const react = { slot: "component", version: "1.0.0", framework: "react" } as const;
const lookup = createComponentLookup(
  new Map(
    (
      [
        ["ui.button", ButtonComponent],
        ["ui.badge", BadgeComponent],
        ["ui.icon", IconComponent],
        ["ui.navigation", NavigationUi],
        ["ui.navigation-heading", NavigationUi],
        ["ui.project-navigation", NavigationUi],
      ] as const
    ).map(([id, render]) => [id, { render: render as UiReactComponent, framework: react.framework }]),
  ),
);

function makeContext(componentId = "test", overrides: Partial<UiComponentContext> = {}): UiComponentContext {
  return {
    instanceId: "nav-test",
    componentId,
    operations: [],
    invoke: () => Promise.resolve({ items: [], total: 0 }),
    signal: new AbortController().signal,
    component: lookup,
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
    ...overrides,
  };
}

async function render(
  Component: UiReactComponent,
  props: unknown,
  context = makeContext(),
): Promise<{
  readonly host: HTMLElement;
  readonly cleanup: () => Promise<void>;
}> {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const value = { ...context, props };
  await SharedReact.act(async () => {
    root.render(
      SharedReact.createElement(
        UiRuntimeContext.Provider,
        { value },
        SharedReact.createElement(Component as never, { context: value, props }),
      ),
    );
    await Promise.resolve();
  });
  return {
    host,
    async cleanup() {
      await SharedReact.act(() => {
        root.unmount();
      });
      host.remove();
    },
  };
}

void test("ui.navigation renders a nav link with active state, depth, icon, count facet and navigation callback", async () => {
  const navigated: string[] = [];
  const props = {
    href: "#docs",
    text: "Documents",
    icon: "file-text",
    iconTone: "muted",
    active: true,
    depth: 1,
    count: 12,
    facet: "attention",
    pending: "…",
    onNavigate: () => navigated.push("docs"),
  } satisfies UiNavigationProps;
  const view = await render(NavigationUi as UiReactComponent, props, makeContext("ui.navigation", { props }));
  try {
    const link = view.host.querySelector<HTMLAnchorElement>("a");
    assert.ok(link);
    assert.equal(link.getAttribute("href"), "#docs");
    assert.equal(link.getAttribute("aria-current"), "page");
    assert.match(link.className, /\bnav-link\b/);
    assert.match(link.className, /\bnav-current\b/);
    assert.match(link.className, /pl-\[30px\]/);
    assert.match(link.textContent, /^Documents…/);
    assert.ok(link.querySelector("svg[data-icon='file-text']"));
    const badge = link.querySelector<HTMLElement>(".nav-count");
    assert.ok(badge);
    assert.equal(badge.textContent, "12");
    assert.equal(badge.dataset.variant, "attention");
    link.click();
    assert.deepEqual(navigated, ["docs"]);
  } finally {
    await view.cleanup();
  }
});

void test("ui.navigation supports inactive links, empty state and explicit trailing content", async () => {
  const props = {
    href: "#empty",
    label: "Empty section",
    empty: true,
    trailing: SharedReact.createElement("span", { "data-trailing": "true" }, "none"),
  } satisfies UiNavigationProps;
  const view = await render(NavigationUi as UiReactComponent, props, makeContext("ui.navigation", { props }));
  try {
    const link = view.host.querySelector<HTMLAnchorElement>("a");
    assert.ok(link);
    assert.match(link.className, /\bnav-link\b/);
    assert.doesNotMatch(link.className, /\bnav-current\b/);
    assert.match(link.className, /\btext-muted\b/);
    assert.equal(link.getAttribute("aria-current"), null);
    assert.equal(link.querySelector("[data-trailing='true']")?.textContent, "none");
  } finally {
    await view.cleanup();
  }
});

void test("ui.navigation-heading renders accessible heading text and optional action without h1-h3 tags", async () => {
  const props = {
    label: "Personal",
    level: 2,
    action: SharedReact.createElement("span", { "data-heading-action": "true" }, "gear"),
  } satisfies UiNavigationHeadingProps;
  const view = await render(NavigationUi as UiReactComponent, props, makeContext("ui.navigation-heading", { props }));
  try {
    const heading = view.host.querySelector<HTMLElement>("[role='heading']");
    assert.ok(heading);
    assert.equal(heading.getAttribute("aria-level"), "2");
    assert.equal(heading.dataset.level, "2");
    assert.equal(heading.textContent, "Personal");
    assert.equal(heading.tagName, "P");
    assert.equal(view.host.querySelector("h2"), null);
    assert.equal(view.host.querySelector("[data-heading-action='true']")?.textContent, "gear");
  } finally {
    await view.cleanup();
  }
});

function navigationZonesProps(navigated: string[]): UiProjectNavigationProps {
  return {
    label: "Project navigation",
    route: ["docs", "getting-started"],
    top: SharedReact.createElement("a", { href: "#", className: "nav-link" }, "Home"),
    groups: [
      {
        id: "docs",
        label: "Documents",
        items: [
          {
            id: "docs.getting-started",
            label: "Getting started",
            href: "#docs/getting-started",
            depth: 1,
            onNavigate: () => navigated.push("getting-started"),
          },
          { id: "docs.api", label: "API", href: "#docs/api", depth: 1 },
        ],
      },
    ],
    bottom: SharedReact.createElement("a", { href: "#settings", className: "nav-link" }, "Settings"),
  };
}

void test("ui.project-navigation renders top/groups/bottom zones, active items by route and group headings", async () => {
  const navigated: string[] = [];
  const props = navigationZonesProps(navigated);
  const context = makeContext("ui.project-navigation", {
    props: props as unknown as Readonly<Record<string, unknown>>,
  });
  const view = await render(NavigationUi as UiReactComponent, props, context);
  try {
    const root = view.host.querySelector<HTMLElement>(".ui-sidebar");
    assert.ok(root);
    assert.equal(root.getAttribute("aria-label"), "Project navigation");
    assert.ok(root.querySelector("[data-section='top'] a.nav-link"));
    assert.ok(root.querySelector("[data-section='groups']"));
    assert.ok(root.querySelector("[data-section='bottom'] a.nav-link"));
    const group = root.querySelector<HTMLElement>("[data-navigation-group='docs']");
    assert.ok(group);
    assert.equal(group.querySelector("[role='heading']")?.textContent, "Documents");
    const active = group.querySelector<HTMLAnchorElement>("a[aria-current='page']");
    assert.ok(active);
    assert.equal(active.textContent, "Getting started");
    assert.match(active.className, /\bnav-current\b/);
    assert.match(active.className, /pl-\[30px\]/);
    active.click();
    assert.deepEqual(navigated, ["getting-started"]);
  } finally {
    await view.cleanup();
  }
});

void test("ui.project-navigation renders item groups and marks activeId items", async () => {
  const props = {
    activeId: "settings",
    items: [
      { id: "overview", label: "Overview", href: "#", section: "top" },
      { id: "settings", label: "Settings", href: "#settings", section: "bottom", count: 1 },
    ],
  } satisfies UiProjectNavigationProps;
  const view = await render(NavigationUi as UiReactComponent, props, makeContext("ui.project-navigation", { props }));
  try {
    const top = view.host.querySelector("[data-section='top']");
    const bottom = view.host.querySelector("[data-section='bottom']");
    assert.ok(top && bottom);
    assert.equal(top.textContent, "Overview");
    const active = bottom.querySelector<HTMLAnchorElement>("a[aria-current='page']");
    assert.ok(active);
    assert.equal(active.textContent, "Settings1");
    assert.equal(bottom.querySelector(".nav-count")?.textContent, "1");
    assert.equal(view.host.querySelector("[data-section='groups']"), null);
  } finally {
    await view.cleanup();
  }
});

void test("nav.sidebar and page.settings.sidebar keep DOM markers when rendered through ui.project-navigation", async () => {
  const pages = [
    {
      pageId: "docs",
      href: "#docs",
      page: { id: "docs", title: "Documents", nav: { section: "top" as const, icon: "file-text" }, nodes: [] },
    },
  ];
  const sidebarContext = makeContext("nav.sidebar", { pages, route: [] });
  const sidebar = await render(SidebarNavigation as UiReactComponent, {}, sidebarContext);
  try {
    const root = sidebar.host.querySelector<HTMLElement>(".ui-sidebar");
    assert.ok(root);
    assert.ok(root.querySelector("[data-section='top'] a.nav-link"));
    assert.ok(root.querySelector("[data-section='groups']"));
    assert.match(root.textContent, /Home/);
    assert.match(root.textContent, /Documents/);
  } finally {
    await sidebar.cleanup();
  }

  const settingsOps = [{ name: "workspace.update-settings", owner: "workspace", description: "Update settings" }];
  const settingsContext = makeContext("page.settings.sidebar", { operations: settingsOps, route: ["settings"] });
  const settings = await render(SettingsSidebar as UiReactComponent, {}, settingsContext);
  try {
    const root = settings.host.querySelector<HTMLElement>("[data-testid='settings-sidebar']");
    assert.ok(root);
    assert.match(root.className, /\bsettings-sidebar\b/);
    assert.ok(root.querySelector("[data-section='top'] [data-testid='settings-back-to-space']"));
    assert.ok(root.querySelector("[data-section='groups'] [data-settings-group='personal']"));
    assert.ok(root.querySelector("[data-section='groups'] [data-settings-group='admin']"));
    assert.ok(root.querySelector("[data-settings-nav='interface']"));
    assert.ok(root.querySelector("[data-settings-group='personal'] [role='heading']"));
    const active = root.querySelector("[data-section='groups'] a.nav-current");
    assert.ok(active);
    assert.match(active.textContent, /Interface/);
  } finally {
    await settings.cleanup();
  }
});
