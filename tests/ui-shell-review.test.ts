import "./dom.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import type { OperationDescriptor } from "../packages/contracts/operations/src/index.ts";
import type { UiReactComponent, UiReactComponentProps, UiSheetProps } from "../packages/contracts/ui/src/index.ts";
import { boot } from "../plugins/interface/web/src/browser.ts";
import { mountWorkspaceRoot } from "../plugins/interface/web/src/react-mount.tsx";
import { loadSlots } from "../plugins/interface/web/src/slots.ts";
import { workspaceLoaderScript } from "../plugins/interface/web/src/workspace-loader.ts";
import { ActivePageView } from "../plugins/interface/web/src/workspace-page.tsx";
import { bootLocalization } from "../plugins/platform/i18n/src/browser.ts";
import { localization } from "../packages/contracts/i18n/src/index.ts";
import ButtonPlugin from "../plugins/ui/button/src/browser.tsx";
import BadgePlugin from "../plugins/ui/badge/src/browser.tsx";
import InputPlugin from "../plugins/ui/input/src/browser.tsx";
import IconPlugin from "../plugins/ui/icon/src/browser.tsx";
import ChoiceMenuPlugin from "../plugins/ui/choice-menu/src/browser.tsx";
import SheetPlugin from "../plugins/ui/sheet/src/browser.tsx";
import ShellPlugin from "../plugins/ui/shell/src/browser.tsx";
import SearchPlugin from "../plugins/ui/search/src/browser.tsx";
import SpaceSwitcherPlugin from "../plugins/ui/space-switcher/src/browser.tsx";
import SidebarPlugin from "../plugins/nav/sidebar/src/browser.tsx";
import NavigationUi from "../plugins/ui/navigation/src/browser.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const OPS: OperationDescriptor[] = [
  {
    name: "fixture.entities",
    owner: "fixture",
    description: "Entities",
    collection: { space: "Core", label: "Entities", columns: ["title"] },
  },
  {
    name: "fixture.docs",
    owner: "fixture",
    description: "Docs",
    collection: { space: "Docs", label: "Guides", columns: ["title"] },
  },
];

function makeSlots(sheetImpl: UiReactComponent = SheetPlugin as UiReactComponent) {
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
    { ...react, url: "/ui/8.js", componentId: "ui.sheet", render: sheetImpl },
    { ...react, url: "/ui/9.js", componentId: "ui.choice-menu", render: ChoiceMenuPlugin },
  ]);
}

function makeNestedFixture() {
  const Container: UiReactComponent = ({ context }: UiReactComponentProps) => {
    const count = context.children?.length ?? 0;
    const text = context.children?.map((child) => child.textContent).join("|") ?? "";
    return SharedReact.createElement("section", { "data-child-count": String(count) }, text);
  };
  const Leaf = () => {
    const span = document.createElement("span");
    span.textContent = "Nested DOM Leaf";
    return span;
  };
  const slots = loadSlots([
    {
      slot: "component",
      version: "1.0.0",
      url: "/ui/c.js",
      componentId: "test.container",
      framework: "react",
      render: Container,
    },
    { slot: "component", version: "1.0.0", url: "/ui/l.js", componentId: "test.leaf", framework: "dom", render: Leaf },
  ]);
  const entry = {
    page: {
      id: "nested-page",
      nodes: [
        {
          componentId: "test.container",
          instanceId: "root-box",
          children: [
            { componentId: "test.leaf", instanceId: "leaf-1" },
            { componentId: "test.container", instanceId: "root-box" },
          ],
        },
      ],
    },
  };
  return { slots, entry };
}

void test("ui.shell renders mobile drawer through replaceable ui.sheet provider", async () => {
  const CustomSheet: UiReactComponent = ({ context, props }: UiReactComponentProps) => {
    const raw = (props ?? context.props ?? {}) as UiSheetProps;
    return SharedReact.createElement(
      "div",
      { "data-sheet-provider": "replacement", "data-open": String(Boolean(raw.open)), "data-title": raw.title ?? "" },
      raw.children as never,
    );
  };
  const slots = makeSlots(CustomSheet);
  const invoke = () => Promise.resolve({ items: [] });
  let el: HTMLElement | undefined;
  await SharedReact.act(async () => {
    el = await slots.renderComponent(
      { componentId: "ui.shell", instanceId: "sh" },
      OPS,
      invoke,
      new AbortController().signal,
    );
  });
  assert.ok(el);
  const sheet = el.querySelector("[data-sheet-provider='replacement']");
  assert.ok(sheet);
  assert.equal(sheet.getAttribute("data-open"), "false");
});
void test("root React render failure falls back to Interface unavailable via error boundary", async () => {
  const BrokenRoot: UiReactComponent = () => {
    throw new Error("boom in root render");
  };
  document.body.innerHTML = `<div id="app"></div>`;
  const origError = console.error;
  console.error = () => {};
  try {
    await SharedReact.act(async () => {
      boot(
        [
          {
            slot: "component",
            version: "1.0.0",
            url: "/ui/root.js",
            componentId: "ui.shell",
            framework: "react",
            render: BrokenRoot,
          },
        ],
        "ui.shell",
      );
      await Promise.resolve();
    });
    const app = document.querySelector("#app");
    assert.ok(app);
    assert.match(app.textContent, /Interface unavailable/);
    assert.equal(app.querySelector(".ui-unavailable")?.getAttribute("data-diagnostic"), "boom in root render");
    assert.equal(app.querySelector("aside"), null);
  } finally {
    console.error = origError;
    document.body.replaceChildren();
  }
});

void test("workspace.js uses dynamic import() so root module evaluation failures still call boot fallback", () => {
  const script = workspaceLoaderScript(
    [{ slot: "component", componentId: "ui.shell", url: "/ui/0.js", version: "1.0.0" }],
    "ui.shell",
  );
  assert.doesNotMatch(script, /^import module0 from/m);
  assert.match(script, /import\(buildUrl\(item\.url\)\)/);
  assert.match(script, /boot\(\[\], rootId, msg\)/);
});

void test("ui.shell localizes visible labels and screen-reader names when the language switches to ru", async () => {
  await bootLocalization({});
  const runtime = localization();
  assert.ok(runtime);
  const prevLang = runtime.language();
  runtime.select("ru");
  assert.equal(document.documentElement.lang, "ru");
  try {
    const slots = makeSlots();
    const invoke = () => Promise.resolve({ items: [] });
    let el: HTMLElement | undefined;
    await SharedReact.act(async () => {
      el = await slots.renderComponent(
        { componentId: "ui.shell", instanceId: "sh-ru" },
        OPS,
        invoke,
        new AbortController().signal,
      );
    });
    assert.ok(el);
    assert.equal(el.querySelector("[data-testid='phone-menu']")?.getAttribute("aria-label"), "Открыть навигацию");
    assert.equal(el.querySelector("[data-testid='reload']")?.getAttribute("aria-label"), "Обновить");
    const themeToggle = el.querySelector("[data-testid='theme-toggle']");
    assert.equal(themeToggle?.getAttribute("aria-label"), "Переключить цветовую тему");
    assert.equal(el.querySelector("[data-testid='search-toggle']")?.getAttribute("aria-label"), "Поиск");
    assert.equal(el.querySelector("aside#app-nav")?.getAttribute("aria-label"), "Навигация по документам");
    assert.match(el.querySelector(".shell-product-switcher")?.textContent ?? "", /Все пространства/);
  } finally {
    runtime.select(prevLang);
  }
});

void test("nav.sidebar shares section counts across layouts and does not refetch on context recreation", async () => {
  const ops = [
    { name: "graph.counts", owner: "graph-operations", description: "Counts" },
    ...Array.from({ length: 24 }, (_, i) => ({
      name: `fixture-${String(i)}.list`,
      owner: "fixture",
      description: "Entities",
      collection: { space: "Core", label: "Entity", columns: ["title"] },
    })),
  ];
  const calls: string[] = [];
  const invoke = (op: string) => {
    calls.push(op);
    return Promise.resolve({ "fixture-0.list": 3 });
  };
  const slots = makeSlots();
  const signal = new AbortController().signal;
  let sidebar: HTMLElement | undefined;
  await SharedReact.act(async () => {
    sidebar = await slots.renderComponent({ componentId: "nav.sidebar", instanceId: "desktop" }, ops, invoke, signal);
    await slots.renderComponent({ componentId: "nav.sidebar", instanceId: "mobile" }, ops, invoke, signal);
  });
  assert.deepEqual(calls, ["graph.counts"]);
  assert.match(sidebar?.textContent ?? "", /3/);

  await SharedReact.act(async () => {
    await slots.renderComponent({ componentId: "nav.sidebar", instanceId: "desktop" }, [...ops], invoke, signal);
  });
  assert.deepEqual(calls, ["graph.counts", "graph.counts"]);
});

void test("ActivePageView preserves declarative UiComponentNode.children and nesting cycle guards", async () => {
  const { slots, entry } = makeNestedFixture();
  const env = slots.envFor(OPS, () => Promise.resolve({}), new AbortController().signal);
  const host = document.createElement("div");
  await SharedReact.act(async () => {
    mountWorkspaceRoot(host, SharedReact.createElement(ActivePageView, { entry, env }));
    await new Promise((r) => setTimeout(r, 20));
  });
  const section = host.querySelector("section[data-child-count='2']");
  assert.ok(section);
  assert.match(section.textContent, /Nested DOM Leaf/);
  assert.match(section.textContent, /Component nesting limit reached\./);
});
