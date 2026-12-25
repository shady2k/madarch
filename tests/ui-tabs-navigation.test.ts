import "./dom.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";
import type { OperationDescriptor } from "../packages/contracts/operations/src/index.ts";
import type {
  UiModule,
  UiPageDefinition,
  UiTabItem,
  UiTabsProps,
  UiToken,
} from "../packages/contracts/ui/src/index.ts";
import { uiExtensions } from "../packages/contracts/ui/src/index.ts";
import { mountWorkspaceRoot } from "../plugins/interface/web/src/react-mount.tsx";
import { UiRuntimeContext } from "../plugins/interface/web/src/react-registry.tsx";
import { loadSlots } from "../plugins/interface/web/src/slots.ts";
import { buildRootContext } from "../plugins/interface/web/src/workspace-node-hooks.ts";
import ButtonPlugin from "../plugins/ui/button/src/browser.tsx";
import BadgePlugin from "../plugins/ui/badge/src/browser.tsx";
import InputPlugin from "../plugins/ui/input/src/browser.tsx";
import IconPlugin from "../plugins/ui/icon/src/browser.tsx";
import ChoiceMenuPlugin from "../plugins/ui/choice-menu/src/browser.tsx";
import SheetPlugin from "../plugins/ui/sheet/src/browser.tsx";
import ShellPlugin from "../plugins/ui/shell/src/browser.tsx";
import SearchPlugin from "../plugins/ui/search/src/browser.tsx";
import SpaceSwitcherPlugin from "../plugins/ui/space-switcher/src/browser.tsx";
import TabsPlugin from "../plugins/ui/tabs/src/browser.tsx";
import SidebarPlugin from "../plugins/nav/sidebar/src/browser.tsx";
import NavigationUi from "../plugins/ui/navigation/src/browser.tsx";
import { createSources, sourcesUi } from "../plugins/page/sources/src/index.ts";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const DEFAULT_PAGES: readonly UiPageDefinition[] = [
  {
    id: "automations",
    title: "Automations",
    route: { prefix: "automations" },
    nav: { icon: "history", section: "top", anyOperation: ["automation.rule.list"] },
    nodes: [],
  },
  { id: "logs", title: "Fill logs", route: { prefix: "logs" }, nodes: [] },
  {
    id: "gated",
    title: "Gated View",
    route: { prefix: "gated" },
    nav: { icon: "folder-git-2", section: "bottom", anyOperation: ["repository.list", "document.list"] },
    nodes: [],
  },
  {
    id: "custom",
    title: "Custom View",
    route: { prefix: "custom" },
    nav: { icon: "compass", section: "top" },
    nodes: [],
  },
];

function makeUiSlots(pages: readonly UiPageDefinition[] = DEFAULT_PAGES) {
  const react = { slot: "component", version: "1.0.0", framework: "react" } as const;
  return loadSlots([
    ...pages.map((page, i) => ({
      slot: "page" as const,
      version: "1.0.0",
      url: `/ui/p${String(i)}.js`,
      pageId: page.id,
      page,
    })),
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
    { ...react, url: "/ui/10.js", componentId: "ui.tabs", render: TabsPlugin },
  ]);
}

const invoke = () => Promise.resolve({ items: [] });

function StatefulTabsHost({ slots }: { readonly slots: ReturnType<typeof loadSlots> }) {
  const [items, setItems] = SharedReact.useState<readonly UiTabItem[]>([
    { id: "a", label: "Alpha", href: "#a" },
    { id: "b", label: "Beta", href: "#b" },
    { id: "c", label: "Gamma", href: "#c" },
  ]);
  const [activeId, setActiveId] = SharedReact.useState("a");
  const Tabs = slots.component<UiTabsProps>("ui.tabs");
  const onClose = (closed: string) => {
    const idx = items.findIndex((item) => item.id === closed);
    const next = items[idx + 1] ?? items[idx - 1];
    if (!next) return;
    setItems(items.filter((item) => item.id !== closed));
    if (closed === activeId) setActiveId(next.id);
  };
  return SharedReact.createElement(Tabs, {
    variant: "chrome",
    activeId,
    label: "Pages",
    items,
    closeLabel: (name: string) => `Close ${name}`,
    onSelect: setActiveId,
    onClose,
  });
}

async function mountStatefulTabs(): Promise<{ readonly host: HTMLElement; readonly cleanup: () => void }> {
  const [slots, host, prevHash] = [makeUiSlots([]), document.createElement("div"), location.hash];
  document.body.append(host);
  const rootCtx = buildRootContext(slots, "ui.tabs", { operations: [], signal: new AbortController().signal }, invoke, {
    route: [],
    pages: [],
    reload: () => {},
  });
  await SharedReact.act(() => {
    mountWorkspaceRoot(
      host,
      SharedReact.createElement(
        UiRuntimeContext.Provider,
        { value: rootCtx },
        SharedReact.createElement(StatefulTabsHost, { slots }),
      ),
    );
  });
  return {
    host,
    cleanup: () => {
      location.hash = prevHash;
      host.remove();
    },
  };
}

void test("ui.tabs activates on Space and ArrowRight with actual focus and selection", async () => {
  const { host, cleanup } = await mountStatefulTabs();
  try {
    const tabs = () => [...host.querySelectorAll<HTMLAnchorElement>('[role="tab"]')];
    assert.equal(tabs()[0]?.getAttribute("aria-selected"), "true");
    const second = tabs()[1];
    assert.ok(second);
    second.focus();
    const space = new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true });
    await SharedReact.act(() => {
      second.dispatchEvent(space);
    });
    assert.equal(space.defaultPrevented, true);
    assert.equal(tabs()[1]?.getAttribute("aria-selected"), "true");
    assert.equal(tabs()[0]?.getAttribute("aria-selected"), "false");

    await SharedReact.act(() => {
      tabs()[1]?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
    });
    assert.equal(document.activeElement, tabs()[2]);
    assert.equal(tabs()[2]?.getAttribute("aria-selected"), "true");
  } finally {
    cleanup();
  }
});

void test("ui.tabs closes via middle-click or keyboard close button and restores focus to remaining tab", async () => {
  const { host, cleanup } = await mountStatefulTabs();
  try {
    const tabs = () => [...host.querySelectorAll<HTMLAnchorElement>('[role="tab"]')];
    tabs()[2]?.focus();
    await SharedReact.act(() => {
      tabs()[2]?.dispatchEvent(new MouseEvent("auxclick", { button: 1, bubbles: true }));
    });
    assert.equal(tabs().length, 2);
    assert.equal(document.activeElement, tabs()[1]);

    const closeAlpha = host.querySelector<HTMLButtonElement>('button[aria-label="Close Alpha"]');
    assert.ok(closeAlpha);
    closeAlpha.focus();
    assert.equal(document.activeElement, closeAlpha);
    await SharedReact.act(() => {
      closeAlpha.click();
    });
    assert.equal(tabs().length, 1);
    assert.equal(tabs()[0]?.dataset.tabId, "b");
    assert.equal(tabs()[0]?.getAttribute("aria-selected"), "true");
    assert.equal(document.activeElement, tabs()[0]);
    assert.equal(host.querySelector("button"), null);
  } finally {
    cleanup();
  }
});

async function readPluginPage(plugin: Plugin, token: UiToken): Promise<UiPageDefinition> {
  let page: UiPageDefinition | undefined;
  const reader: Plugin = {
    manifest: { version: "0.1.0", id: "reader", requires: [token], provides: [] },
    setup(ctx) {
      const raw = ctx.get(token);
      if (!raw) return;
      const list: readonly UiModule[] = Array.isArray(raw) ? (raw as readonly UiModule[]) : [raw as UiModule];
      const entry = list.find((item): item is Extract<UiModule, { slot: "page" }> => item.slot === "page");
      page = entry?.page;
    },
  };
  const kernel = createKernel({
    plugins: [plugin, reader],
    grants: {
      [token.name]: { read: [], provide: [...plugin.manifest.provides] },
      reader: { read: [token], provide: [] },
    },
    inspectExtensions: ({ name }) =>
      name === token.name ? (value) => uiExtensions(value as UiModule | readonly UiModule[]) : undefined,
  });
  await kernel.start();
  await kernel.stop();
  assert.ok(page);
  return page;
}

const hrefs = (links: readonly (readonly [string | null, string])[]) => links.map(([h]) => h);

void test("nav.sidebar shows sources only with connection access and hides logs", async () => {
  const sourcesPage = await readPluginPage(createSources(), sourcesUi);
  assert.equal(sourcesPage.route?.prefix, "sources");
  const slots = makeUiSlots([...DEFAULT_PAGES, sourcesPage]);
  const signal = new AbortController().signal;
  const renderNav = async (ops: readonly OperationDescriptor[]) => {
    let el: HTMLElement | undefined;
    await SharedReact.act(async () => {
      el = await slots.renderComponent({ componentId: "nav.sidebar", instanceId: "nav" }, ops, invoke, signal);
    });
    assert.ok(el);
    return [...el.querySelectorAll("a")].map((a) => [a.getAttribute("href"), a.textContent.trim()] as const);
  };
  const visible = await renderNav([{ name: "automation.rule.list", owner: "automation", description: "Rules" }]);
  assert.deepEqual(hrefs(visible), ["#", "#automations", "#custom"]);
  assert.ok(visible.some(([h, text]) => h === "#custom" && text === "Custom View"));
  const connections = { name: "connections.list", owner: "connections", description: "Sources" };
  assert.ok(hrefs(await renderNav([connections])).includes("#sources"));
  const docOp = { name: "document.list", owner: "document", description: "Docs" };
  const repoOp = { name: "repository.list", owner: "repository", description: "Repos" };
  for (const ops of [[docOp], [repoOp], [docOp, repoOp]]) {
    const links = await renderNav(ops);
    assert.deepEqual(hrefs(links), ["#", "#custom", "#gated"]);
    assert.ok(links.some(([h, text]) => h === "#gated" && text === "Gated View"));
  }
});
