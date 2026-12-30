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
});

const components: Record<string, (p: Record<string, unknown>) => ReactElement> = {
  "ui.badge": (p) => createElement("span", { "data-badge": String(p.variant) }, p.children as ReactElement),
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

test("dependency view renders status list without pseudo-diagram mode or switcher", () => {
  const host = mount({ nodes });
  expect(host.querySelector("[data-testid='dependency-view']")?.getAttribute("data-view")).toBe("list");
  expect(host.querySelector("[data-testid='dependency-list']")?.querySelectorAll("[data-node-id]").length).toBe(3);
  expect(host.querySelector("[data-testid='dependency-diagram']")).toBeNull();
  expect(host.querySelector("[data-testid='dependency-view-diagram']")).toBeNull();
  expect(host.querySelector("[data-testid='dependency-view-list']")).toBeNull();
  expect(host.textContent).toContain("Pending");
  expect(host.textContent).toContain("Depends on: Graph");
  expect(host.textContent).toContain("Depends on: Selected plugin");
});

test("dependency view shows empty state", () => {
  const emptyHost = mount({ nodes: [] });
  expect(emptyHost.querySelector("[data-testid='dependency-view']")?.getAttribute("data-view")).toBe("list");
  expect(emptyHost.querySelector("[data-testid='dependency-view']")?.textContent).toContain("No dependencies.");
});

test("dependency view hides opaque IDs and filesystem paths from visible card text", () => {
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
  const host = mount({ nodes: rawNodes });
  expect(host.textContent).toContain("Depends on: Repositories");
  expect(host.textContent).not.toContain("/tmp/demo");
  expect(host.textContent).not.toContain(uuid);
  expect(host.textContent).not.toContain("repo:code.repository");
});

test("dependency view hides raw plugin, kind, and unit metadata while keeping readable details", () => {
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
  const host = mount({ nodes: metaNodes });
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

test("dependency view wraps titles by word instead of overflow-wrap:anywhere", () => {
  const firstNode = nodes[0];
  if (!firstNode) throw new Error("expected sample node");
  const ruNodes: UiDependencyViewProps["nodes"] = [
    {
      ...firstNode,
      id: "adr",
      title: "Архитектурные решения",
      pluginName: "entity.adr",
      dependsOn: ["graph"],
    },
  ];
  const host = mount({ nodes: ruNodes, defaultView: "responsive" });
  const titleEl = [...host.querySelectorAll("span")].find((el) => el.textContent === "Архитектурные решения");
  expect(titleEl).toBeDefined();
  expect(titleEl?.className).toContain("break-words");
  expect(titleEl?.className).not.toContain("overflow-wrap:anywhere");
  for (const el of host.querySelectorAll("[data-node-id] *")) {
    expect(el.className).not.toContain("overflow-wrap:anywhere");
  }
});
