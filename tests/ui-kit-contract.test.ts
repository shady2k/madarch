import "./dom.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { UiButtonProps, UiComponentContext, UiReactComponent } from "../packages/contracts/ui/src/index.ts";
import { mountReactComponent } from "../plugins/interface/web/src/react-mount.tsx";
import { createComponentLookup } from "../plugins/interface/web/src/react-registry.tsx";
import BadgePlugin from "../plugins/ui/badge/src/browser.tsx";
import ButtonPlugin from "../plugins/ui/button/src/browser.tsx";
import CardPlugin from "../plugins/ui/card/src/browser.tsx";
import IconPlugin from "../plugins/ui/icon/src/browser.tsx";
import SidebarPlugin from "../plugins/nav/sidebar/src/browser.tsx";
import { GlossaryBoard } from "../plugins/view/glossary/src/parts.tsx";
import { AreaMenu } from "../plugins/view/catalog/src/parts.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const lookup = createComponentLookup(
  new Map<string, { render: UiReactComponent; framework: "react" }>([
    ["ui.badge", { render: BadgePlugin, framework: "react" }],
    ["ui.button", { render: ButtonPlugin as UiReactComponent, framework: "react" }],
    ["ui.card", { render: CardPlugin, framework: "react" }],
    ["ui.icon", { render: IconPlugin, framework: "react" }],
  ]),
);

function makeCtx(props?: Record<string, unknown>, extra?: Partial<UiComponentContext>): UiComponentContext {
  return {
    instanceId: "kit-contract",
    componentId: "test",
    operations: [],
    invoke: () => Promise.resolve({}),
    signal: new AbortController().signal,
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
    component: lookup,
    ...(props ? { props } : {}),
    ...extra,
  };
}

function mount(
  comp: UiReactComponent,
  props: Record<string, unknown>,
  extra?: Partial<UiComponentContext>,
): HTMLElement {
  let host: HTMLElement | undefined;
  void SharedReact.act(() => {
    host = mountReactComponent(comp, makeCtx(props, extra));
  });
  assert.ok(host);
  return host;
}

void test("ui.card tile renders rows, items, heading, and content without dropping fields", () => {
  const withRows = mount(CardPlugin, {
    variant: "tile",
    title: "Tile Title",
    description: "Tile Desc",
    badge: "v1",
    rows: [
      { key: "r1", content: SharedReact.createElement("span", null, "Row Alpha"), className: "custom-row" },
      { key: "r2", content: SharedReact.createElement("span", null, "Row Beta") },
    ],
  });
  const tile = withRows.querySelector<HTMLElement>("[data-variant=tile]");
  assert.ok(tile);
  assert.equal(tile.querySelector("h3")?.textContent, "Tile Title");
  assert.ok(tile.textContent.includes("Tile Desc"));
  assert.ok(tile.textContent.includes("v1"));
  const [first, second] = tile.querySelectorAll("ul.divide-y li");
  assert.ok(first && second);
  assert.equal(first.className, "custom-row");
  assert.equal(first.textContent, "Row Alpha");
  assert.equal(second.textContent, "Row Beta");

  const withItems = mount(CardPlugin, {
    variant: "tile",
    items: [{ label: "Item One", meta: "m1" }],
    content: SharedReact.createElement("p", null, "Tile Content"),
  });
  assert.ok(withItems.textContent.includes("Item One"));
  assert.ok(withItems.textContent.includes("m1"));
  assert.ok(withItems.textContent.includes("Tile Content"));
});

void test("ui.card renders rows list and omits empty header block when heading fields are absent", () => {
  const host = mount(CardPlugin, {
    rows: [
      { key: "a", content: SharedReact.createElement("span", null, "First") },
      { key: "b", content: SharedReact.createElement("span", null, "Second") },
    ],
  });
  const section = host.querySelector("section.ui-card");
  assert.ok(section);
  assert.equal(section.children.length, 1);
  assert.equal(section.firstElementChild?.className.includes("p-4"), true);
  assert.equal(section.querySelectorAll("h3").length, 0);
  const rows = [...section.querySelectorAll("ul.divide-y li")];
  assert.deepEqual(
    rows.map((li) => li.textContent),
    ["First", "Second"],
  );
});

void test("ui.card soft and ruled variants own surface and divider styling", () => {
  const soft = mount(CardPlugin, {
    variant: "soft",
    content: SharedReact.createElement("span", null, "Soft body"),
  }).querySelector("section[data-variant=soft]");
  assert.ok(soft);
  assert.ok(soft.className.includes("bg-[var(--surface-soft)]"));
  assert.ok(soft.className.includes("rounded-[var(--radius-panel)]"));
  assert.ok(soft.className.includes("p-3"));

  const ruled = mount(CardPlugin, {
    variant: "ruled",
    content: SharedReact.createElement("span", null, "Ruled body"),
  }).querySelector("div[data-variant=ruled]");
  assert.ok(ruled);
  assert.ok(ruled.className.includes("border-b"));
  assert.ok(ruled.className.includes("border-line"));
  assert.ok(ruled.className.includes("pb-2.5"));
});

void test("ui.button nav variant and active ghost preserve active surface on hover", () => {
  const mountBtn = (p: UiButtonProps) => mount(ButtonPlugin as UiReactComponent, p as Record<string, unknown>);
  const activeNav = mountBtn({ variant: "nav", size: "sm", href: "#home", "aria-current": "page", children: "Home" });
  const aActive = activeNav.querySelector("a");
  assert.ok(aActive);
  assert.equal(aActive.getAttribute("data-variant"), "nav");
  assert.ok(aActive.className.includes("bg-[var(--surface-active)]"));
  assert.ok(aActive.className.includes("rounded-[var(--radius-row)]"));
  assert.ok(aActive.className.includes("py-[7px]"));
  assert.ok(aActive.className.includes("font-[550]"));
  assert.equal(aActive.className.includes("hover:bg-[var(--surface-hover)]"), false);

  const idleNav = mountBtn({ variant: "nav", size: "default", href: "#page", children: "Page" }).querySelector("a");
  assert.ok(idleNav);
  assert.ok(idleNav.className.includes("py-[9px]"));
  assert.ok(idleNav.className.includes("font-normal"));
  assert.ok(idleNav.className.includes("hover:bg-[var(--surface-hover)]"));

  const ghostActiveLink = mountBtn({
    variant: "ghost",
    href: "#cur",
    "aria-current": "page",
    className: "bg-[var(--surface-active)]",
    children: "Cur",
  }).querySelector("a");
  assert.ok(ghostActiveLink);
  assert.equal(ghostActiveLink.className.includes("hover:bg-[var(--surface-hover)]"), false);

  const ghostActiveBtn = mountBtn({
    variant: "ghost",
    "aria-current": "true",
    className: "bg-[var(--surface-active)]",
    children: "Sel",
  }).querySelector("button");
  assert.ok(ghostActiveBtn);
  assert.equal(ghostActiveBtn.className.includes("hover:enabled:bg-[var(--surface-hover)]"), false);
});

void test("sidebar and glossary board delegate visual contracts to UI Kit", () => {
  const sb = mount(
    SidebarPlugin,
    {},
    {
      operations: [
        {
          name: "task.list",
          owner: "task",
          description: "t",
          collection: { space: "S", label: "Tasks", columns: ["title"] },
        },
      ],
    },
  );
  const homeLink = sb.querySelector("a.nav-link");
  assert.ok(homeLink);
  assert.equal(homeLink.getAttribute("data-variant"), "nav");
  assert.equal(homeLink.className.includes("!"), false);

  const boardWrap = mount(
    () =>
      SharedReact.createElement(GlossaryBoard, {
        env: { context: makeCtx(), schema: null },
        terms: [{ id: "1", key: "T-1", title: "Term", summary: "Def", facet: "active", raw: {} }],
        onOpen: () => undefined,
      }),
    {},
  );
  const col = boardWrap.querySelector("section[data-variant=soft]");
  assert.ok(col);
  assert.ok(col.className.includes("gap-2"));
  assert.equal(col.firstElementChild?.className.includes("mb-2"), false);
});

void test("catalog area menu delegates divider styling to ui.card ruled variant", () => {
  const mountMenu = (open: boolean) =>
    mount(
      () =>
        SharedReact.createElement(AreaMenu, {
          context: makeCtx(),
          areas: [{ id: "tasks", label: "Tasks", items: [] }],
          allCount: 1,
          selectedArea: "",
          selectedLabel: "All areas",
          onToggle: () => undefined,
          open,
          onSelect: () => undefined,
        }),
      {},
    ).querySelector("div[data-variant=ruled]");

  const ruledClosed = mountMenu(false);
  assert.ok(ruledClosed);
  assert.ok(ruledClosed.className.includes("hidden"));
  assert.ok(ruledClosed.className.includes("border-b"));

  const ruledOpen = mountMenu(true);
  assert.ok(ruledOpen);
  assert.equal(ruledOpen.className.includes("hidden"), false);
  assert.ok(ruledOpen.className.includes("mt-2"));
  assert.ok(ruledOpen.querySelector("ul[data-testid=catalog-area-menu]"));
});
