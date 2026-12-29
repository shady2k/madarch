import { afterEach, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { UiComponentContext, UiDependencyViewProps } from "../packages/contracts/ui/src/index.ts";
import DependencyView from "../plugins/ui/dependency-view/src/browser.tsx";

if (typeof document === "undefined") GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
const roots: Root[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) {
    act(() => {
      root.unmount();
    });
  }
  document.body.innerHTML = "";
  window.matchMedia = matchMedia;
});

const originalMatchMedia = window.matchMedia.bind(window);
const matchMedia = window.matchMedia;
function stubMobile(mobile: boolean): void {
  window.matchMedia = (query) =>
    Object.defineProperty(originalMatchMedia.call(window, query), "matches", { value: mobile });
}

const components: Record<string, (p: Record<string, unknown>) => ReactElement> = {
  "ui.badge": (p) => createElement("span", { "data-badge": String(p.variant) }, p.children as ReactElement),
  "ui.button": (p) =>
    createElement(
      "button",
      {
        type: "button",
        "aria-pressed": p["aria-pressed"],
        "data-testid": p["data-testid"],
        onClick: p.onClick as () => void,
      },
      p.children as ReactElement,
    ),
  "ui.card": (p) =>
    createElement(
      "div",
      { className: typeof p.className === "string" ? p.className : "", "data-card": "" },
      p.content as ReactElement,
    ),
  "ui.icon": (p) => createElement("span", { "data-icon": String(p.name) }),
};

function makeContext(): UiComponentContext {
  const ctx: UiComponentContext = {
    instanceId: "dep-root",
    componentId: "ui.dependency-view",
    operations: [],
    invoke: () => Promise.resolve({}),
    signal: new AbortController().signal,
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
    hasReactComponent: (id) => Object.hasOwn(components, id),
    component: ((id: string) => (p: Record<string, unknown>) =>
      components[id]?.(p) ?? null) as UiComponentContext["component"],
  };
  return ctx;
}

const nodes: UiDependencyViewProps["nodes"] = [
  {
    id: "selected",
    title: "Selected plugin",
    kind: "plugin",
    unit: "plugin",
    pluginId: "selected",
    pluginName: "Selected plugin",
    dependsOn: ["graph"],
    reason: "selected",
    status: "pending",
    counters: {},
  },
  {
    id: "graph",
    title: "Graph",
    kind: "plugin",
    unit: "plugin",
    pluginId: "graph",
    pluginName: "Graph",
    dependsOn: [],
    reason: "dependency",
    status: "done",
    counters: {},
  },
  {
    id: "consumer",
    title: "Consumer",
    kind: "plugin",
    unit: "plugin",
    pluginId: "consumer",
    pluginName: "Consumer",
    dependsOn: ["selected"],
    reason: "gap",
    status: "waiting",
    counters: {},
  },
];

function mount(props: UiDependencyViewProps): HTMLElement {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  const ctx = makeContext();
  act(() => {
    root.render(createElement(DependencyView, { context: ctx, props }));
  });
  return host;
}

test("dependency view switches between diagram and list", () => {
  stubMobile(false);
  const host = mount({ nodes, defaultView: "responsive" });
  expect(host.querySelector("[data-testid='dependency-view']")?.getAttribute("data-view")).toBe("structure");
  expect(host.querySelector("[data-testid='dependency-diagram']")?.querySelectorAll("[data-node-id]").length).toBe(3);
  expect(host.textContent).toContain("Pending");
  expect(host.textContent).toContain("Depends on: Graph");
  expect(host.textContent).toContain("Depends on: Selected plugin");
  act(() => {
    host.querySelector<HTMLButtonElement>("[data-testid='dependency-view-list']")?.click();
  });
  expect(host.querySelector("[data-testid='dependency-view']")?.getAttribute("data-view")).toBe("list");
  expect(host.querySelector("[data-testid='dependency-list']")).not.toBeNull();
  expect(host.querySelector("[data-testid='dependency-diagram']")).toBeNull();
  act(() => {
    host.querySelector<HTMLButtonElement>("[data-testid='dependency-view-diagram']")?.click();
  });
  expect(host.querySelector("[data-testid='dependency-diagram']")).not.toBeNull();
});

test("dependency view defaults to list on mobile and shows empty state", () => {
  stubMobile(true);
  const host = mount({ nodes, defaultView: "responsive" });
  expect(host.querySelector("[data-testid='dependency-view']")?.getAttribute("data-view")).toBe("list");
  const emptyHost = mount({ nodes: [], defaultView: "responsive" });
  expect(emptyHost.querySelector("[data-testid='dependency-view']")?.textContent).toContain("No dependencies.");
});

test("dependency view hides opaque IDs and filesystem paths from visible card text", () => {
  stubMobile(false);
  const uuid = "fc3d0953-1111-4222-8333-444455556666";
  const rawNodes: UiDependencyViewProps["nodes"] = [
    {
      id: "repo:code.repository:/tmp/demo",
      title: "Repositories",
      kind: "",
      unit: "/tmp/demo",
      pluginId: "repo",
      pluginName: "",
      dependsOn: [`repo:missing:${uuid}`],
      reason: "selected",
      status: "done",
      counters: {},
    },
    {
      id: "repo:code.commit:/tmp/demo",
      title: "Commits",
      kind: "",
      unit: uuid,
      pluginId: "repo",
      pluginName: "",
      dependsOn: ["repo:code.repository:/tmp/demo"],
      reason: "dependency",
      status: "done",
      counters: {},
    },
  ];
  const host = mount({ nodes: rawNodes, defaultView: "responsive" });
  expect(host.textContent).toContain("Depends on: Repositories");
  expect(host.textContent).not.toContain("/tmp/demo");
  expect(host.textContent).not.toContain(uuid);
  expect(host.textContent).not.toContain("repo:code.repository");
});

test("dependency view hides raw plugin, kind, and unit metadata while keeping readable details", () => {
  stubMobile(false);
  const metaNodes: UiDependencyViewProps["nodes"] = [
    {
      id: "people",
      title: "Участники",
      kind: "entity.person",
      unit: "people",
      pluginId: "people",
      pluginName: "People",
      dependsOn: [],
      reason: "selected",
      status: "pending",
      counters: {},
    },
    {
      id: "docs",
      title: "Документация",
      kind: "entity.document",
      unit: "docs",
      pluginId: "markdown",
      pluginName: "Markdown",
      dependsOn: ["people"],
      reason: "dependency",
      status: "waiting",
      summary: "Готово к запуску",
      counters: {},
    },
  ];
  const host = mount({ nodes: metaNodes, defaultView: "responsive" });
  expect(host.textContent).toContain("Участники");
  expect(host.textContent).toContain("Документация");
  expect(host.textContent).toContain("Готово к запуску");
  expect(host.textContent).toContain("Depends on: Участники");
  expect(host.textContent).not.toContain("People");
  expect(host.textContent).not.toContain("entity.person");
  expect(host.textContent).not.toContain("people");
  expect(host.textContent).not.toContain("Markdown");
  expect(host.textContent).not.toContain("entity.document");
  expect(host.textContent).not.toContain("docs");
});
