import type { UiComponentContext } from "../packages/contracts/ui/src/index.ts";
import "./dom.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { SharedReact } from "./ui-platform-widgets.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { uiPlugin, type UiContribution, type UiToken } from "../packages/contracts/ui/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createWeb } from "../plugins/interface/web/src/index.ts";
import { mountReactComponent } from "../plugins/interface/web/src/react-mount.tsx";
import { createComponentLookup } from "../plugins/interface/web/src/react-registry.tsx";
import BadgePlugin from "../plugins/ui/badge/src/browser.tsx";
import ButtonPlugin from "../plugins/ui/button/src/browser.tsx";
import IconPlugin from "../plugins/ui/icon/src/browser.tsx";
import InputPlugin from "../plugins/ui/input/src/browser.tsx";
import PageHeaderPlugin from "../plugins/ui/page-header/src/browser.tsx";
import ShellPlugin from "../plugins/ui/shell/src/browser.tsx";
import { createSidebar, sidebarUi } from "../plugins/nav/sidebar/src/index.ts";
import { createHome, homeUi } from "../plugins/page/home/src/index.ts";
import { createPageObject, pageObjectUi } from "../plugins/page/object/src/index.ts";
import { PRODUCT_MANAGEMENT_PRESET } from "../plugins/preset/product-management/src/index.ts";
import { createMemoryGraphStorage } from "../plugins/storage/graph-memory/src/index.ts";
import HomeView from "../plugins/page/home/src/browser.tsx";
import SidebarNavigation from "../plugins/nav/sidebar/src/browser.tsx";
import NavigationUi from "../plugins/ui/navigation/src/browser.tsx";
import CardComponent from "../plugins/ui/card/src/browser.tsx";
import SearchComponent from "../plugins/ui/search/src/browser.tsx";
import SpaceSwitcherComponent from "../plugins/ui/space-switcher/src/browser.tsx";
import type { UiComponentNode, UiReactComponent } from "../packages/contracts/ui/src/index.ts";
import { createProductManagementRuntime, templateOps } from "./product-management-template.test.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const emptyHost = {
  current: () => ({
    principal: { id: "pm-owner" },
    workspaceId: "pm-space-1",
    revision: "1",
    permissions: [],
    opaque: undefined,
    signal: new AbortController().signal,
  }),
  subscribe: () => () => {},
};

async function fetchUiSlots(port: number, homeSlot?: readonly [UiToken, ReturnType<typeof uiPlugin>]) {
  const slots = [
    [sidebarUi, createSidebar()],
    ...(homeSlot ? [homeSlot] : []),
    [pageObjectUi, createPageObject()],
  ] as const;
  const tokens = slots.map(([t]) => t);
  const holder: { k?: ReturnType<typeof createKernel> } = {};
  const health = () => holder.k?.health() ?? { live: false, ready: false };
  const web = createWeb({ health, plugins: () => [], port }, tokens);
  const k = createKernel({
    plugins: [createOperations({ host: emptyHost, providers: [] }), ...slots.map(([, p]) => p), web],
    grants: {
      ...Object.fromEntries(tokens.map((token) => [token.name, { read: [], provide: [token] }])),
      operations: { read: [], provide: [{ name: "operations", version: "1.0.0" }] },
      web: { read: [{ name: "operations", version: "1.0.0" }, ...tokens], provide: [] },
    },
  });
  holder.k = k;
  await k.start();
  const ui = (await (await fetch(`http://127.0.0.1:${String(port)}/api/ui`)).json()) as UiContribution[];
  await k.stop();
  return ui;
}

const UI_REGISTRY: Record<string, UiReactComponent> = {
  "ui.card": CardComponent,
  "ui.space-switcher": SpaceSwitcherComponent,
  "ui.search": SearchComponent,
};

const lookupComponent = createComponentLookup(
  new Map([
    ["ui.card", { render: CardComponent, framework: "react" }],
    ["ui.badge", { render: BadgePlugin, framework: "react" }],
    ["ui.button", { render: ButtonPlugin, framework: "react" }],
    ["ui.icon", { render: IconPlugin, framework: "react" }],
    ["ui.input", { render: InputPlugin, framework: "react" }],
    ["ui.page-header", { render: PageHeaderPlugin, framework: "react" }],
    ["ui.navigation", { render: NavigationUi, framework: "react" }],
    ["ui.navigation-heading", { render: NavigationUi, framework: "react" }],
    ["ui.project-navigation", { render: NavigationUi, framework: "react" }],
    ["ui.search", { render: SearchComponent, framework: "react" }],
    ["ui.space-switcher", { render: SpaceSwitcherComponent, framework: "react" }],
    ["nav.sidebar", { render: SidebarNavigation, framework: "react" }],
  ]),
);

function makeRenderer(
  operations: Awaited<ReturnType<ReturnType<typeof createProductManagementRuntime>["describeAll"]>>,
  invoke: UiComponentContext["invoke"],
  signal: AbortSignal,
  renderBlock: (_format: string, source: string) => HTMLElement,
) {
  const renderComponent = (node: UiComponentNode) => {
    const Comp = UI_REGISTRY[node.componentId];
    if (!Comp) return Promise.resolve(document.createElement("div"));
    return Promise.resolve(
      mountReactComponent(Comp, {
        instanceId: node.instanceId,
        componentId: node.componentId,
        operations,
        invoke,
        signal,
        renderBlock,
        renderComponent,
        component: lookupComponent,
        ...(node.props ? { props: node.props } : {}),
      }),
    );
  };
  return renderComponent;
}

async function renderPmViews(rt: ReturnType<typeof createProductManagementRuntime>) {
  await rt.call(templateOps.apply, { requestId: "apply-home" });
  const descriptors = await rt.describeAll();
  const signal = new AbortController().signal;
  const renderBlock = (_format: string, source: string) => {
    const p = document.createElement("p");
    p.textContent = source;
    return p;
  };
  const invoke = rt.invoke;
  const renderComponent = makeRenderer(descriptors, invoke, signal, renderBlock);
  let navEl: HTMLElement | undefined;
  let homeEl: HTMLElement | undefined;
  await SharedReact.act(async () => {
    navEl = mountReactComponent(ShellPlugin, {
      instanceId: "shell-0",
      componentId: "ui.shell",
      operations: descriptors,
      invoke,
      signal,
      renderBlock,
      renderComponent,
      component: lookupComponent,
    });
    homeEl = mountReactComponent(HomeView, {
      instanceId: "home-main",
      componentId: "page.home",
      props: PRODUCT_MANAGEMENT_PRESET.views.home,
      operations: descriptors,
      invoke,
      signal,
      renderBlock,
      renderComponent,
      component: lookupComponent,
    });
    await new Promise((r) => setTimeout(r, 20));
  });
  assert.ok(navEl && homeEl);
  return { navEl, homeEl };
}

void test("home plugin renders via UI Kit, is replaceable as page without editing web, and nav hides Operations/Plugins", async () => {
  const rt = createProductManagementRuntime(createMemoryGraphStorage(), PRODUCT_MANAGEMENT_PRESET.permissions);
  await rt.kernel.start();
  try {
    const { navEl, homeEl } = await renderPmViews(rt);
    const navLinks = [...navEl.querySelectorAll("a")].map((a) => a.textContent);
    assert.ok(navLinks.length >= 1 && !navLinks.includes("Operations") && !navLinks.includes("Plugins"));
    assert.equal(homeEl.querySelector("h1")?.textContent, "Product management");
    assert.ok(navEl.querySelector(".ui-space-switcher"));
    assert.ok(navEl.querySelector(".ui-search"));
    assert.equal(homeEl.querySelector('a[href^="#collection/"]'), null);
    assert.ok(!homeEl.textContent.includes("No records yet."));
    assert.ok(!homeEl.querySelector(".ui-evidence-panel"));
    assert.equal(homeEl.querySelectorAll(".record-section").length, 0);
  } finally {
    await rt.kernel.stop();
  }
  const hasHome = (ui: UiContribution[]) => ui.some((c) => c.slot === "page" && c.pageId === "home");
  assert.ok(hasHome(await fetchUiSlots(17841, [homeUi, createHome()])));
  const customUi: UiToken = { name: "view.custom-home", version: "1.0.0" };
  const custom = uiPlugin(customUi, {
    slot: "page",
    version: "1.0.0",
    pageId: "home",
    page: { id: "home", nodes: [] },
  });
  assert.ok(hasHome(await fetchUiSlots(17842, [customUi, custom])));
  assert.ok(!hasHome(await fetchUiSlots(17843)));
});
