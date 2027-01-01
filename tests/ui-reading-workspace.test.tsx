import "./dom.ts";
import { expect, test } from "bun:test";
import { createElement, type ReactElement } from "react";
import type { UiComponentContext, UiReactComponentProps } from "../packages/contracts/ui/src/index.ts";
import { mountReactComponent } from "../plugins/interface/web/src/react-mount.tsx";
import ReadingPage from "../plugins/ui/reading-page/src/browser.tsx";
import ReadingWorkspace from "../plugins/ui/reading-workspace/src/browser.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type StubProps = {
  items?: readonly { id: string; label: string; value?: string }[];
  activeId?: string;
  active?: boolean;
  onSelect?: (id: string) => void;
  onClick?: () => void;
  onChange?: React.InputEventHandler<HTMLInputElement>;
  text?: React.ReactNode;
  trailing?: React.ReactNode;
  content?: React.ReactNode;
  children?: React.ReactNode;
  value?: string;
  title?: string;
  source?: string;
  placeholder?: string;
  "aria-label"?: string;
};
type Stub = (p: StubProps) => ReactElement;
const str = (value: string | undefined): string => (typeof value === "string" ? value : "");

const stubs: Record<string, Stub> = {
  "ui.tabs": (p) =>
    createElement(
      "div",
      { "data-tabs": "" },
      ...(p.items ?? []).map((item) =>
        createElement(
          "button",
          {
            key: item.id,
            type: "button",
            "data-tab": item.id,
            "data-active": String(p.activeId === item.id),
            onClick: () => p.onSelect?.(item.id),
          },
          item.label,
        ),
      ),
    ),
  "ui.navigation": (p) =>
    createElement(
      "button",
      {
        type: "button",
        "data-nav": "",
        "data-active": String(Boolean(p.active)),
        onClick: p.onClick,
      },
      p.text,
      p.trailing ? createElement("span", { "data-trailing": "" }, p.trailing) : null,
    ),
  "ui.input": (p) =>
    createElement("input", {
      "data-search": "",
      value: str(p.value),
      placeholder: str(p.placeholder),
      "aria-label": str(p["aria-label"]),
      onInput: p.onChange,
    }),
  "ui.card": (p) =>
    createElement(
      "section",
      { "data-card": "", "data-title": str(p.title) },
      createElement("h2", null, str(p.title)),
      p.content,
    ),
  "ui.definition-list": (p) =>
    createElement(
      "dl",
      { "data-definition-list": "" },
      ...(p.items ?? []).map((item) =>
        createElement("div", { key: item.id, "data-field": item.id }, item.label, ": ", item.value),
      ),
    ),
  "ui.page-header": (p) => createElement("header", { "data-title": str(p.title) }),
  "ui.reading-page": (p) => createElement("article", { "data-page": "", "data-title": str(p.title) }, p.children),
  "ui.reading-route": () => createElement("div", { "data-route": "" }),
  "ui.button": (p) => createElement("button", { type: "button" }, p.children),
  "ui.reading-content": (p) => createElement("div", { "data-reading-content": "", "data-source": str(p.source) }),
};

function contextFor(): UiComponentContext {
  return {
    instanceId: "reading-workspace",
    componentId: "test",
    operations: [],
    invoke: () => Promise.resolve({}),
    signal: new AbortController().signal,
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
    hasReactComponent: (id: string) => Object.hasOwn(stubs, id),
    component: (id: string) => {
      const stub = stubs[id];
      if (!stub) throw new Error(`unexpected component ${id}`);
      return (props: object) => stub(props as StubProps);
    },
  };
}

async function mount<Props extends object>(
  Component: (p: UiReactComponentProps<Props>) => ReactElement,
  props: Props,
): Promise<HTMLElement> {
  let host: HTMLElement | undefined;
  await SharedReact.act(async () => {
    host = mountReactComponent(({ context }) => createElement(Component, { context, props }), contextFor());
    await Promise.resolve();
  });
  expect(host).toBeTruthy();
  document.body.appendChild(host as HTMLElement);
  return host as HTMLElement;
}

async function click(target: Element | null): Promise<void> {
  expect(target).toBeTruthy();
  await SharedReact.act(() => {
    (target as HTMLElement).dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

async function type(input: Element, value: string): Promise<void> {
  await SharedReact.act(() => {
    (input as HTMLInputElement).value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const labels = {
  pages: "Pages",
  search: "Search",
  history: "History",
  details: "Details",
  searchPlaceholder: "Find",
  emptyPages: "No pages",
  emptySearch: "Nothing",
  emptyHistory: "No history",
  pageLabel: "Page",
  contextLabel: "Context",
  recordsLabel: "Related records",
};

const pages = [
  { id: "p1", title: "Alpha", context: "First section", records: [{ id: "r1", title: "Alpha record" }] },
  { id: "p2", title: "Beta", context: "Second section", records: [{ id: "r2", title: "Beta record" }] },
];

const workspaceProps = {
  pages,
  labels,
  history: [{ id: "h1", title: "Earlier", pageId: "p2", context: "Past" }],
};

test("ReadingWorkspace switches tabs, filters pages and records, and opens a page", async () => {
  const opened: string[] = [];
  const changed: string[] = [];
  const host = await mount(ReadingWorkspace, {
    ...workspaceProps,
    onPageOpen: (page: { id: string }) => opened.push(page.id),
    onPageChange: (id: string) => changed.push(id),
  });
  expect(host.querySelector('[data-tab="pages"]')?.getAttribute("data-active")).toBe("true");
  expect(host.textContent).toContain("Alpha");
  expect(host.textContent).toContain("Beta");
  expect(host.querySelector('[data-page][data-title="Alpha"]')).toBeTruthy();
  const beta = [...host.querySelectorAll("[data-nav]")].find((el) => el.textContent.includes("Beta"));
  await click(beta as Element);
  expect(opened).toEqual(["p2"]);
  expect(changed).toEqual(["p2"]);
  expect(host.querySelector('[data-page][data-title="Beta"]')).toBeTruthy();
  await click(host.querySelector('[data-tab="search"]'));
  const input = host.querySelector("input[data-search]");
  expect(input).toBeTruthy();
  await type(input as Element, "Beta record");
  expect(host.textContent).toContain("Beta");
  expect(host.querySelector("[data-nav]")?.textContent).not.toContain("Alpha");
});

test("ReadingWorkspace tracks history, opens stored pages and keeps one details panel", async () => {
  const changed: string[] = [];
  const host = await mount(ReadingWorkspace, {
    ...workspaceProps,
    onPageChange: (id: string) => changed.push(id),
  });
  expect(host.querySelectorAll("[data-testid='reading-workspace-details']")).toHaveLength(1);
  expect(host.querySelector("[data-definition-list]")?.textContent).toContain("Alpha");
  expect(host.querySelector("[data-definition-list]")?.textContent).toContain("Related records: 1");
  await click(host.querySelector('[data-tab="history"]'));
  expect(host.textContent).toContain("Earlier");
  const earlier = [...host.querySelectorAll("[data-nav]")].find((el) => el.textContent.includes("Earlier"));
  await click(earlier as Element);
  expect(changed).toEqual(["p2"]);
  expect(host.querySelector('[data-page][data-title="Beta"]')).toBeTruthy();
});

test("ReadingPage keeps local open-record state and reports selection", async () => {
  const changes: (string | undefined)[] = [];
  const host = await mount(ReadingPage, {
    title: "Guide",
    records: [
      { id: "r1", title: "Record One", content: "First body" },
      { id: "r2", title: "Record Two", content: "Second body" },
    ],
    defaultOpenRecordId: "r1",
    onOpenRecordChange: (id: string | undefined) => changes.push(id),
  });
  expect(host.querySelector("[data-card]")?.textContent).toContain("Record One");
  const second = [...host.querySelectorAll("[data-nav]")].find((el) => el.textContent.includes("Record Two"));
  await click(second as Element);
  expect(host.querySelector("[data-card]")?.textContent).toContain("Record Two");
  expect(host.querySelector('[data-open-record="r2"]')).toBeTruthy();
  expect(changes).toEqual(["r2"]);
});

test("ReadingWorkspace shows active page details overriding shared details", async () => {
  const host = await mount(ReadingWorkspace, {
    labels,
    details: createElement("p", null, "Shared details"),
    pages: [
      { id: "d1", title: "Alpha", details: createElement("p", null, "Alpha details") },
      { id: "d2", title: "Beta", details: createElement("p", null, "Beta details") },
      { id: "d3", title: "Gamma" },
    ],
  });
  const details = () => host.querySelector("[data-testid='reading-workspace-details']")?.textContent;
  expect(details()).toContain("Alpha details");
  await click([...host.querySelectorAll("[data-nav]")].find((el) => el.textContent.includes("Beta")) ?? null);
  expect(details()).toContain("Beta details");
  await click([...host.querySelectorAll("[data-nav]")].find((el) => el.textContent.includes("Gamma")) ?? null);
  expect(details()).toContain("Shared details");
});
