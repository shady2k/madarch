import { afterEach, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type {
  UiComponentContext,
  UiInlineContentProps,
  UiReactComponentProps,
} from "../packages/contracts/ui/src/index.ts";
import Card from "../plugins/ui/card/src/browser.tsx";
import InlineContent from "../plugins/ui/inline-content/src/browser.tsx";
import Table from "../plugins/ui/table/src/browser.tsx";

if (typeof document === "undefined") GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const roots: Root[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) {
    act(() => {
      root.unmount();
    });
  }
  document.body.innerHTML = "";
});

function makeContext(withInline: boolean, props?: UiComponentContext["props"]): UiComponentContext {
  const registry: Record<string, (p: UiReactComponentProps<object>) => ReactElement | null> = {
    "ui.badge": (p) =>
      createElement("span", { "data-badge": "" }, (p.props as { children?: ReactElement } | undefined)?.children),
    "ui.button": (p) => {
      const bp = (p.props as { href?: string; children?: ReactElement; className?: string } | undefined) ?? {};
      return bp.href
        ? createElement("a", { href: bp.href, className: bp.className }, bp.children)
        : createElement("button", { type: "button", className: bp.className }, bp.children);
    },
    "ui.icon": () => createElement("span", { "data-icon": "" }),
    ...(withInline
      ? {
          "ui.inline-content": (p: UiReactComponentProps<object>) =>
            InlineContent(p as UiReactComponentProps<UiInlineContentProps>),
        }
      : {}),
  };
  const ctx: UiComponentContext = {
    instanceId: "preview-md",
    componentId: "ui.card",
    operations: [],
    invoke: () => Promise.resolve({}),
    signal: new AbortController().signal,
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
    hasReactComponent: (id) => Object.hasOwn(registry, id),
    component: (id: string) => {
      const comp = registry[id];
      return (p: object) => comp?.({ context: ctx, props: p }) ?? null;
    },
    ...(props ? { props } : {}),
  };
  return ctx;
}

function mount(el: ReactElement): HTMLElement {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  act(() => {
    root.render(el);
  });
  return host;
}

test("ui.card renders inline markdown cleanly in headings, item titles and previews", () => {
  const props = {
    variant: "reading",
    title: "ADR `Map`",
    description: "Use auth\\_\\* for `#889`",
    items: [
      {
        label: "ADR-0008: auth\\_\\* policy",
        description: "Stores `#889` in `Map` without raw backticks",
        href: "#adr/8",
      },
    ],
  };
  const ctx = makeContext(true, props);
  const host = mount(createElement(Card, { context: ctx, props }));
  expect(host.textContent).toContain("ADR Map");
  expect(host.textContent).toContain("Use auth_* for #889");
  expect(host.textContent).toContain("ADR-0008: auth_* policy");
  expect(host.textContent).toContain("Stores #889 in Map without raw backticks");
  expect(host.textContent).not.toContain("`");
  expect(host.textContent).not.toContain("\\_");
  expect(host.textContent).not.toContain("\\*");
  const codes = [...host.querySelectorAll("code.ui-inline-code")].map((el) => el.textContent);
  expect(codes).toEqual(["Map", "#889", "#889", "Map"]);
  for (const el of host.querySelectorAll("h3, p, a, span")) {
    expect(el.className).not.toContain("overflow-wrap:anywhere");
  }
});

test("ui.card falls back cleanly when ui.inline-content is absent", () => {
  const props = {
    variant: "reading",
    title: "Plain card",
    items: [{ label: "Item one", description: "Description one", href: "#one" }],
  };
  const ctx = makeContext(false, props);
  const host = mount(createElement(Card, { context: ctx, props }));
  expect(host.textContent).toContain("Plain card");
  expect(host.textContent).toContain("Item one");
  expect(host.textContent).toContain("Description one");
});

test("ui.table renders inline markdown cleanly in control title and subtitle", () => {
  const props = {
    columns: ["label"],
    rows: [{ id: "adr-8", label: "ADR-0008: auth\\_\\* `#889`" }],
    rowControls: () => ({ href: "#adr/8", subtitle: "Uses `Map` instead of `Object`" }),
  };
  const ctx = makeContext(true, props);
  const host = mount(createElement(Table, { context: ctx, props: props as never }));
  expect(host.textContent).toContain("ADR-0008: auth_* #889");
  expect(host.textContent).toContain("Uses Map instead of Object");
  expect(host.textContent).not.toContain("`");
  expect(host.textContent).not.toContain("\\_");
  expect(host.textContent).not.toContain("\\*");
  const codes = [...host.querySelectorAll("code.ui-inline-code")].map((el) => el.textContent);
  expect(codes).toEqual(["#889", "Map", "Object"]);
});
