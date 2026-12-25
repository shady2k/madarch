import "./dom.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { installLocalization, localization } from "../packages/contracts/i18n/src/index.ts";
import type { OperationDescriptor } from "../packages/contracts/operations/src/index.ts";
import type { UiComponentContext } from "../packages/contracts/ui/src/index.ts";
import { mountReactComponent } from "../plugins/interface/web/src/react-mount.tsx";
import { createComponentLookup } from "../plugins/interface/web/src/react-registry.tsx";
import { loadSlots } from "../plugins/interface/web/src/slots.ts";
import SidebarPlugin from "../plugins/nav/sidebar/src/browser.tsx";
import { bootLocalization } from "../plugins/platform/i18n/src/browser.ts";
import BadgePlugin from "../plugins/ui/badge/src/browser.tsx";
import ButtonPlugin from "../plugins/ui/button/src/browser.tsx";
import CardPlugin from "../plugins/ui/card/src/browser.tsx";
import ChoiceMenuPlugin from "../plugins/ui/choice-menu/src/browser.tsx";
import IconPlugin from "../plugins/ui/icon/src/browser.tsx";
import LanguageSwitcher from "../plugins/ui/language-switcher/src/browser.tsx";
import PageHeaderPlugin from "../plugins/ui/page-header/src/browser.tsx";
import TabsPlugin from "../plugins/ui/tabs/src/browser.tsx";
import { PRODUCT_MANAGEMENT_PRESET } from "../plugins/preset/product-management/src/index.ts";
import HomePlugin from "../plugins/page/home/src/browser.tsx";
import { createLogs } from "../plugins/page/logs/src/index.ts";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const lookup = createComponentLookup(
  new Map([
    ["ui.badge", { render: BadgePlugin, framework: "react" }],
    ["ui.button", { render: ButtonPlugin, framework: "react" }],
    ["ui.card", { render: CardPlugin, framework: "react" }],
    ["ui.choice-menu", { render: ChoiceMenuPlugin, framework: "react" }],
    ["ui.icon", { render: IconPlugin, framework: "react" }],
    ["ui.page-header", { render: PageHeaderPlugin, framework: "react" }],
    ["ui.tabs", { render: TabsPlugin, framework: "react" }],
  ]),
);

const GLOSSARY_NAV = { collections: { "glossary-term.list": { navigation: { pageId: "glossary" } } } };
const SIDEBAR_OPS: OperationDescriptor[] = [
  {
    name: "glossary-term.list",
    owner: "glossary",
    description: "Glossary",
    collection: { space: "Entities", label: "Glossary", columns: ["title"] },
  },
  {
    name: "requirement.list",
    owner: "req",
    description: "Req",
    collection: { space: "Entities", label: "Requirements", columns: ["title"] },
  },
  { name: "events.list", owner: "events", description: "Events" },
  { name: "automation.rule.list", owner: "auto", description: "Automations" },
  { name: "graph.counts", owner: "graph", description: "Counts" },
];

const navPage = (
  pageId: string,
  title: string,
  nav: NonNullable<NonNullable<UiComponentContext["pages"]>[number]["page"]["nav"]>,
  nodes: NonNullable<UiComponentContext["pages"]>[number]["page"]["nodes"] = [],
): NonNullable<UiComponentContext["pages"]>[number] => ({
  pageId,
  href: `#${pageId}`,
  page: { id: pageId, title, route: { prefix: pageId }, nav, nodes },
});

const SIDEBAR_PAGES: NonNullable<UiComponentContext["pages"]> = [
  navPage("glossary", "Glossary", { icon: "book-open", section: "top" }, [
    { componentId: "view.glossary", instanceId: "g", props: GLOSSARY_NAV },
  ]),
  navPage("settings", "Settings", { icon: "settings", section: "bottom" }),
  navPage("events", "Events", { icon: "activity", section: "bottom", anyOperation: ["events.list"] }),
  navPage("automations", "Automations", {
    icon: "activity",
    section: "bottom",
    anyOperation: ["automation.rule.list"],
  }),
];

function makeContext(overrides: Partial<UiComponentContext> = {}): UiComponentContext {
  return {
    instanceId: "alx-5121-test",
    componentId: "test",
    operations: [],
    invoke: () => Promise.resolve({}),
    signal: new AbortController().signal,
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
    component: lookup,
    ...overrides,
  };
}

async function mountAsync(
  component: Parameters<typeof mountReactComponent>[0],
  overrides: Partial<UiComponentContext> = {},
): Promise<HTMLElement> {
  let el: HTMLElement | undefined;
  await SharedReact.act(async () => {
    el = mountReactComponent(component, makeContext(overrides));
    await new Promise((r) => setTimeout(r, 15));
  });
  assert.ok(el);
  return el;
}

void test("sidebar renders single non-sticky bottom block in order and deduplicates glossary with count", async () => {
  const el = await mountAsync(SidebarPlugin, {
    operations: SIDEBAR_OPS,
    pages: SIDEBAR_PAGES,
    invoke: (op) => Promise.resolve(op === "graph.counts" ? { "glossary-term.list": 13, "requirement.list": 4 } : {}),
  });
  assert.equal(el.querySelectorAll(`a[href="#collection/glossary-term.list"]`).length, 0);
  const glossaryBadge = el.querySelector(`a[href="#glossary"] .nav-count`);
  assert.ok(glossaryBadge);
  assert.equal(glossaryBadge.textContent, "13");
  assert.equal(glossaryBadge.getAttribute("data-variant"), "key");
  const bottomGroup = el.querySelector(`.nav-bottom-group[data-section="bottom"]`);
  assert.ok(bottomGroup);
  const bottomLinks = [...bottomGroup.querySelectorAll("a.nav-link")];
  assert.deepEqual(
    bottomLinks.map((a) => a.getAttribute("href")),
    ["#automations", "#events", "#settings"],
  );
  assert.equal(
    bottomLinks.some((a) => a.className.includes("sticky")),
    false,
  );
  let logsModules: readonly {
    readonly slot: string;
    readonly pageId?: string;
    readonly page?: { readonly nav?: { readonly section?: string } };
  }[] = [];
  await createLogs().setup({
    provide: (_t: unknown, v: unknown) => {
      logsModules = Array.isArray(v) ? (v as typeof logsModules) : [];
    },
  } as never);
  assert.equal(logsModules.find((m) => m.slot === "page" && m.pageId === "events")?.page?.nav?.section, "bottom");
});

function assertGlobe(trigger: HTMLButtonElement | null | undefined): asserts trigger is HTMLButtonElement {
  assert.ok(trigger && trigger.className.includes("!w-7") && trigger.className.includes("!h-7"));
  assert.ok(!trigger.className.includes("md:!w-auto") && trigger.getAttribute("data-variant") === "ghost");
  assert.equal(trigger.getAttribute("aria-label"), "Interface language: English");
  assert.equal(trigger.getAttribute("title"), "Interface language: English");
  assert.ok(trigger.querySelector(`svg[data-icon="globe"]`) && !trigger.querySelector(`svg[data-icon="chevron-down"]`));
}

void test("language switcher renders compact 28x28 globe icon trigger for narrow screens", async () => {
  const prev = [document.documentElement.lang, localization(), localStorage.getItem("madarch.language")] as const;
  localStorage.setItem("madarch.language", "en");
  try {
    await bootLocalization({});
    const react = { slot: "component", version: "1.0.0", framework: "react" } as const;
    const slots = loadSlots([
      { ...react, componentId: "ui.language-switcher", url: "/ui/lang.js", render: LanguageSwitcher },
      { ...react, componentId: "ui.choice-menu", url: "/ui/choice.js", render: ChoiceMenuPlugin },
      { ...react, componentId: "ui.button", url: "/ui/btn.js", render: ButtonPlugin },
      { ...react, componentId: "ui.icon", url: "/ui/icon.js", render: IconPlugin },
    ]);
    let view: HTMLElement | undefined;
    await SharedReact.act(async () => {
      const target = { componentId: "ui.language-switcher", instanceId: "lang-compact" };
      view = await slots.renderComponent(target, [], () => Promise.resolve({}), new AbortController().signal);
      document.body.append(view);
    });
    const trigger = view?.querySelector<HTMLButtonElement>(`[data-testid="language-switcher"]`);
    assertGlobe(trigger);
    await SharedReact.act(() => {
      trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    assert.equal(trigger.getAttribute("aria-expanded"), "true");
    assert.ok(document.body.querySelector(`[role="menu"]`));
    assert.ok(document.body.querySelector(`[data-testid="language-switcher-en"]`));
    assert.ok(document.body.querySelector(`[data-testid="language-switcher-ru"]`));
  } finally {
    document.body.innerHTML = "";
    installLocalization(prev[1]);
    document.documentElement.lang = prev[0];
    if (prev[2] === null) localStorage.removeItem("madarch.language");
    else localStorage.setItem("madarch.language", prev[2]);
  }
});

void test("home badge uses madarch · sha and reading card uses sans-serif heading with arrow-right", async () => {
  const ops: OperationDescriptor[] = [
    { name: "workspace.current", owner: "ws", description: "Workspace" },
    { name: "repository.list", owner: "repo", description: "Repos" },
    {
      name: "file.list",
      owner: "file",
      entityKind: "code.file",
      description: "Files",
      collection: { space: "S", label: "Files", columns: ["path"] },
    },
  ];
  const replies: Readonly<Record<string, unknown>> = {
    "workspace.current": { workspace: { name: "madarch kernel-v2 stand" } },
    "repository.list": { items: [{ tree_snapshot: "ec082c0123456" }] },
    "file.list": { items: [{ id: "f-1", path: "src/index.ts" }] },
  };
  const homeEl = await mountAsync(HomePlugin, {
    operations: ops,
    props: PRODUCT_MANAGEMENT_PRESET.views.home,
    invoke: (name) => Promise.resolve(replies[name] ?? { items: [] }),
  });
  const revBadge = homeEl.querySelector("header .ui-badge");
  assert.ok(revBadge);
  assert.equal(revBadge.getAttribute("data-variant"), "neutral");
  assert.equal(revBadge.textContent, "madarch · ec082c0");
  const heading = homeEl.querySelector("section.home-reading-group h3");
  assert.ok(heading?.className.includes("--font-sans") && !heading.className.includes("--font-serif"));
  const link = homeEl.querySelector(`section.home-reading-group a[href^="#object/code.file/"]`);
  assert.ok(link?.querySelector("span span span")?.className.includes("font-medium"));
  assert.ok(link?.querySelector(`svg[data-icon="arrow-right"]`));
});

void test("icon maps table sort, save-as, and column toggle icons instead of fallback circles", async () => {
  for (const name of ["arrow-up", "arrow-down", "arrow-up-down", "save", "square", "check-square"]) {
    const host = await mountAsync(IconPlugin, { props: { name } });
    const svg = host.querySelector(`svg[data-icon="${name}"]`);
    assert.ok(svg, name);
    assert.equal(svg.classList.contains("lucide-circle"), false, name);
  }
  document.body.innerHTML = "";
});
