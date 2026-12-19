import type { OperationDescriptor } from "@madarch/contract-operations";
import type {
  CollectionPage,
  HomePage,
  ObjectPage,
  OnboardingPage,
  RelationPanel,
  Renderer,
  UiComponentContext,
  UiComponentNode,
  UiContribution,
  UiReactView,
  UiSlots,
} from "@madarch/contract-ui";
import { renderNode, renderPage, type ComponentEntry, type PageEntry } from "./compose.ts";
import { alert, element, mount } from "./dom-host.ts";
import { mountReactView } from "./react-mount.tsx";

interface NormalizedViews {
  home?: (page: HomePage) => HTMLElement | Promise<HTMLElement>;
  navigation?: (operations: readonly OperationDescriptor[]) => HTMLElement;
  tabs?: (operations: readonly OperationDescriptor[]) => HTMLElement;
  collection?: (page: CollectionPage) => Promise<HTMLElement> | HTMLElement;
  object?: (page: ObjectPage) => Promise<HTMLElement> | HTMLElement;
  relations?: (panel: RelationPanel) => HTMLElement;
  onboarding?: (page: OnboardingPage) => Promise<HTMLElement> | HTMLElement;
}

type BrowserContribution =
  | {
      [K in keyof Omit<UiSlots, "page.v1" | "theme.v1">]: UiContribution & {
        readonly slot: K;
        readonly render: UiSlots[K];
      };
    }[keyof Omit<UiSlots, "page.v1" | "theme.v1">]
  | (UiContribution & { readonly slot: "page.v1"; readonly render?: UiSlots["page.v1"] })
  | (UiContribution & { readonly slot: "theme.v1"; readonly render?: UiSlots["theme.v1"] });

function makeRenderBlock(renderers: ReadonlyMap<string, UiSlots["renderer.v1"]>): Renderer {
  const dispatch: Renderer = (format, source) => {
    try {
      const render = renderers.get(format);
      return render ? render(format, source, dispatch) : element("pre", source);
    } catch {
      return element("pre", source);
    }
  };
  return dispatch;
}

function addRenderer(
  renderers: Map<string, UiSlots["renderer.v1"]>,
  item: Extract<BrowserContribution, { slot: "renderer.v1" }>,
): void {
  for (const format of item.formats ?? []) {
    if (!renderers.has(format)) renderers.set(format, item.render);
  }
}

function addPage(pages: Map<string, PageEntry>, item: Extract<BrowserContribution, { slot: "page.v1" }>): void {
  if (!item.pageId || !item.page || pages.has(item.pageId)) return;
  pages.set(item.pageId, {
    page: item.page,
    ...(item.render ? { render: item.render } : {}),
    ...(item.framework ? { framework: item.framework } : {}),
  });
}

function addComponent(
  components: Map<string, ComponentEntry>,
  item: Extract<BrowserContribution, { slot: "component.v1" }>,
): void {
  if (item.componentId && !components.has(item.componentId)) {
    components.set(item.componentId, { render: item.render, framework: item.framework ?? "dom" });
  }
}

function wrapView(
  item: Exclude<BrowserContribution, { slot: "renderer.v1" | "component.v1" | "page.v1" | "theme.v1" }>,
) {
  if (item.framework !== "react") return item.render;
  if (item.slot === "navigation" || item.slot === "tabs") {
    const view = item.render as UiReactView<{ readonly operations: readonly OperationDescriptor[] }>;
    return (operations: readonly OperationDescriptor[]) => mountReactView(view, { operations });
  }
  if (item.slot === "relations") {
    const view = item.render as UiReactView<{ readonly panel: RelationPanel }>;
    return (panel: RelationPanel) => mountReactView(view, { panel });
  }
  const view = item.render as UiReactView<{ readonly page: unknown }>;
  return (page: unknown) => mountReactView(view, { page });
}

function register(
  item: BrowserContribution,
  renderers: Map<string, UiSlots["renderer.v1"]>,
  views: NormalizedViews,
  components: Map<string, ComponentEntry>,
  pages: Map<string, PageEntry>,
): void {
  if (item.slot === "theme.v1") return;
  if (item.slot === "renderer.v1") {
    addRenderer(renderers, item);
    return;
  }
  if (item.slot === "page.v1") {
    addPage(pages, item);
    return;
  }
  if (item.slot === "component.v1") {
    addComponent(components, item);
    return;
  }
  if (!Object.hasOwn(views, item.slot)) Object.assign(views, { [item.slot]: wrapView(item) });
}

export function loadSlots(contributions: readonly BrowserContribution[]) {
  const renderers = new Map<string, UiSlots["renderer.v1"]>();
  const views: NormalizedViews = {};
  const components = new Map<string, ComponentEntry>();
  const pages = new Map<string, PageEntry>();
  for (const item of contributions) register(item, renderers, views, components, pages);
  const renderBlock = makeRenderBlock(renderers);
  const envFor = (
    operations: readonly OperationDescriptor[],
    invoke: UiComponentContext["invoke"],
    signal: AbortSignal,
  ) => ({ components, renderBlock, operations, invoke, signal });
  return {
    views,
    components,
    pages,
    renderBlock,
    renderComponent: (
      node: UiComponentNode,
      operations: readonly OperationDescriptor[],
      invoke: UiComponentContext["invoke"],
      signal: AbortSignal,
    ) => renderNode(node, envFor(operations, invoke, signal)),
    renderPage: (
      pageId: string,
      operations: readonly OperationDescriptor[],
      invoke: UiComponentContext["invoke"],
      signal: AbortSignal,
    ) => {
      const entry = pages.get(pageId);
      return entry ? renderPage(entry, envFor(operations, invoke, signal)) : undefined;
    },
  };
}

export function routeComposedPage(
  view: string | undefined,
  name: string | undefined,
  operations: readonly OperationDescriptor[],
  invoke: UiComponentContext["invoke"],
  signal: AbortSignal,
  slots: ReturnType<typeof loadSlots>,
): HTMLElement | Promise<HTMLElement> | undefined {
  if (view === "page" && name) return slots.renderPage(name, operations, invoke, signal) ?? alert("Page unavailable.");
  if (!view || view === "home") return slots.renderPage("home", operations, invoke, signal);
  return undefined;
}

export async function mountWorkspaceTabs(
  slots: ReturnType<typeof loadSlots>,
  operations: readonly OperationDescriptor[],
  invoke: UiComponentContext["invoke"],
): Promise<void> {
  if (slots.views.tabs) {
    mount("#tabs").replaceChildren(slots.views.tabs(operations));
    return;
  }
  if (!slots.components.has("ui.tabs")) return;
  const node = { componentId: "ui.tabs", instanceId: "workspace-tabs" };
  mount("#tabs").replaceChildren(await slots.renderComponent(node, operations, invoke, new AbortController().signal));
}
