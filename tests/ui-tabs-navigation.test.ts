import "../plugins/renderer/mermaid/src/dom-init.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import type { OperationDescriptor } from "../packages/contracts/operations/src/index.ts";
import type { UiPageDefinition } from "../packages/contracts/ui/src/index.ts";
import { loadSlots } from "../plugins/interface/web/src/slots.ts";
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
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PAGES: readonly UiPageDefinition[] = [
  { id: "home", title: "Project Map", defaultRoute: { priority: 1 }, nodes: [] },
  { id: "onboarding", title: "Setup", defaultRoute: { priority: 10 }, nodes: [] },
  {
    id: "runs",
    title: "Fill runs",
    route: { prefix: "runs" },
    nav: { icon: "history", section: "top", anyOperation: ["fill.status"] },
    nodes: [],
  },
  { id: "logs", title: "Fill logs", route: { prefix: "logs" }, nodes: [] },
  {
    id: "sources",
    title: "Sources",
    route: { prefix: "sources" },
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

function makeSlots(pages: readonly UiPageDefinition[] = PAGES) {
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
    { ...react, url: "/ui/8.js", componentId: "ui.sheet", render: SheetPlugin },
    { ...react, url: "/ui/9.js", componentId: "ui.choice-menu", render: ChoiceMenuPlugin },
    { ...react, url: "/ui/10.js", componentId: "ui.tabs", render: TabsPlugin },
  ]);
}

const invoke = () => Promise.resolve({ items: [] });

async function renderTabs(props: Readonly<Record<string, unknown>>): Promise<HTMLElement> {
  const slots = makeSlots([]);
  let el: HTMLElement | undefined;
  await SharedReact.act(async () => {
    el = await slots.renderComponent(
      { componentId: "ui.tabs", instanceId: "tabs-test", props },
      [],
      invoke,
      new AbortController().signal,
    );
  });
  assert.ok(el);
  return el;
}

void test("ui.tabs supports close button, middle-click close, and keyboard navigation", async () => {
  const closed: string[] = [];
  const selected: string[] = [];
  const el = await renderTabs({
    variant: "chrome",
    activeId: "a",
    label: "Pages",
    items: [
      { id: "a", label: "Alpha", href: "#a" },
      { id: "b", label: "Beta", href: "#b" },
    ],
    closeLabel: (name: string) => `Close ${name}`,
    onSelect: (id: string) => selected.push(id),
    onClose: (id: string) => closed.push(id),
  });
  const tabs = el.querySelectorAll<HTMLAnchorElement>('[role="tab"]');
  assert.equal(tabs.length, 2);
  assert.equal(tabs[0]?.getAttribute("aria-selected"), "true");
  await SharedReact.act(() => {
    tabs[0]?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  });
  assert.deepEqual(selected, ["b"]);
  await SharedReact.act(() => {
    tabs[1]?.dispatchEvent(new MouseEvent("auxclick", { button: 1, bubbles: true }));
  });
  assert.deepEqual(closed, ["b"]);
  const closeAlpha = el.querySelector<HTMLButtonElement>('button[aria-label="Close Alpha"]');
  assert.ok(closeAlpha);
  await SharedReact.act(() => {
    closeAlpha.click();
  });
  assert.deepEqual(closed, ["b", "a"]);
});

void test("ui.tabs hides close button when only one tab is open", async () => {
  const slots = makeSlots([]);
  const closed: string[] = [];
  let el: HTMLElement | undefined;
  await SharedReact.act(async () => {
    el = await slots.renderComponent(
      {
        componentId: "ui.tabs",
        instanceId: "tabs-single",
        props: {
          variant: "chrome",
          activeId: "only",
          items: [{ id: "only", label: "Only", href: "#only" }],
          onClose: (id: string) => closed.push(id),
        },
      },
      [],
      invoke,
      new AbortController().signal,
    );
  });
  assert.ok(el);
  assert.equal(el.querySelector("button"), null);
  await SharedReact.act(() => {
    el?.querySelector('[role="tab"]')?.dispatchEvent(new MouseEvent("auxclick", { button: 1, bubbles: true }));
  });
  assert.deepEqual(closed, []);
});

void test("nav.sidebar builds links from page contributions, hides stub logs, and shows Sources on document.list", async () => {
  const slots = makeSlots();
  const signal = new AbortController().signal;
  const renderNav = async (ops: readonly OperationDescriptor[]) => {
    let el: HTMLElement | undefined;
    await SharedReact.act(async () => {
      el = await slots.renderComponent({ componentId: "nav.sidebar", instanceId: "nav" }, ops, invoke, signal);
    });
    assert.ok(el);
    return [...el.querySelectorAll("a")].map((a) => [a.getAttribute("href"), a.textContent.trim()]);
  };

  const withFill = await renderNav([{ name: "fill.status", owner: "fill", description: "Fill status" }]);
  assert.ok(withFill.some(([href]) => href === "#runs"));
  assert.ok(withFill.some(([href, text]) => href === "#custom" && text === "Custom View"));
  assert.equal(
    withFill.some(([href]) => href === "#logs"),
    false,
  );
  assert.equal(
    withFill.some(([href]) => href === "#sources"),
    false,
  );

  const withDocs = await renderNav([{ name: "document.list", owner: "document", description: "Docs" }]);
  assert.ok(withDocs.some(([href, text]) => href === "#sources" && text === "Sources"));
  assert.equal(
    withDocs.some(([href]) => href === "#runs"),
    false,
  );
});

void test("ui.shell open page tabs derive titles from contributed pages and operations without a hardcoded map", async () => {
  const slots = makeSlots();
  const signal = new AbortController().signal;
  const ops: OperationDescriptor[] = [
    {
      name: "adr.list",
      owner: "adr",
      description: "ADRs",
      collection: { space: "Architecture", label: "ADRs", columns: ["title"] },
    },
  ];
  const renderShell = async (route: readonly string[]) => {
    let el: HTMLElement | undefined;
    await SharedReact.act(async () => {
      el = await slots.renderComponent({ componentId: "ui.shell", instanceId: "sh" }, ops, invoke, signal, { route });
    });
    assert.ok(el);
    return el.querySelector('[role="tab"]')?.textContent.trim();
  };

  assert.equal(await renderShell(["custom"]), "Custom View");
  assert.equal(await renderShell(["sources"]), "Sources");
  assert.equal(await renderShell(["collection", "adr.list", "adr-1"]), "ADRs · adr-1");
  assert.equal(await renderShell([]), "Project Map");
});
