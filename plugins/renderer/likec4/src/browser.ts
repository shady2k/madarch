import { likec4PreviewOperation } from "@madarch/contract-renderer";
import { UI_DIAGRAM_VIEWPORT_EVENT, type UiDiagramViewportCommand, type UiSlots } from "@madarch/contract-ui";
import { LikeC4Model } from "@likec4/core/model";
import { LikeC4ModelProvider, ReactLikeC4, type LikeC4DiagramProps, type OnInitialized } from "likec4/react";
import { createElement } from "react";
import { createRoot } from "react-dom/client";

// ReactLikeC4 renders its canvas in a shadow root. The app's theme tokens
// inherit into it, but the canvas rules must be installed inside that root.
const canvasStyles = `
  .likec4-shadow-root [data-likec4-color] {
    --likec4-palette-fill: var(--surface-active) !important;
    --likec4-palette-stroke: var(--border) !important;
    --likec4-palette-hiContrast: var(--text) !important;
    --likec4-palette-loContrast: var(--text-secondary) !important;
    --likec4-palette-relation-stroke: var(--border) !important;
    --likec4-palette-relation-label: var(--text) !important;
    --likec4-palette-relation-label-bg: var(--surface-page) !important;
  }
  .likec4-shadow-root .react-flow__attribution { display: none; }
`;

function modelOf(model: object | undefined) {
  if (!model || !("views" in model) || !model.views || typeof model.views !== "object") return undefined;
  const views = model.views;
  const view = Object.hasOwn(views, "index")
    ? "index" in views
      ? views.index
      : undefined
    : Object.values<object>({ ...views })[0];
  return isView(view)
    ? { model: LikeC4Model.create(model as Parameters<typeof LikeC4Model.create>[0]), viewId: view.id }
    : undefined;
}

function isView(view: unknown): view is LikeC4DiagramProps["view"] {
  return Boolean(
    view && typeof view === "object" && "id" in view && "bounds" in view && "nodes" in view && "edges" in view,
  );
}

function disposeOnRemoval(host: HTMLElement, signal: AbortSignal, root: ReturnType<typeof createRoot>) {
  const observer = new MutationObserver(() => {
    if (!host.isConnected) dispose();
  });
  function dispose() {
    observer.disconnect();
    signal.removeEventListener("abort", dispose);
    queueMicrotask(() => {
      root.unmount();
    });
  }
  observer.observe(document.body, { childList: true, subtree: true });
  signal.addEventListener("abort", dispose, { once: true });
}

function interactionProps(
  onActivate: Parameters<UiSlots["renderer"]>[3] extends infer O
    ? O extends { onActivate?: infer F }
      ? F
      : undefined
    : undefined,
) {
  if (!onActivate) return {};
  return {
    onNodeClick: (node: { readonly kind: string; readonly id: string }) => {
      onActivate({ type: node.kind === "area" ? "group" : "node", id: node.id });
    },
    onEdgeClick: (edge: { readonly id: string }) => {
      onActivate({ type: "edge", id: edge.id });
    },
  };
}

function connectViewport(host: HTMLElement, signal: AbortSignal): OnInitialized {
  return ({ xyflow }) => {
    const viewport = xyflow as {
      getZoom(): number;
      fitView(): Promise<boolean>;
      zoomTo(zoom: number): Promise<boolean>;
    };
    const handle = (event: Event) => {
      const { detail } = event as CustomEvent<UiDiagramViewportCommand>;
      if (detail.type === "read") detail.report(viewport.getZoom() * 100);
      else if (detail.type === "fit") void viewport.fitView();
      else void viewport.zoomTo(detail.percent / 100);
    };
    host.addEventListener(UI_DIAGRAM_VIEWPORT_EVENT, handle, { signal });
  };
}

function mountLikeC4(
  host: HTMLElement,
  layout: NonNullable<ReturnType<typeof modelOf>>,
  dark: boolean,
  onActivate: Parameters<typeof interactionProps>[0],
  signal: AbortSignal,
) {
  const root = createRoot(host);
  root.render(
    createElement(
      LikeC4ModelProvider,
      { likec4model: layout.model },
      createElement(ReactLikeC4, {
        viewId: layout.viewId,
        colorScheme: dark ? "dark" : "light",
        className: "h-full w-full",
        keepAspectRatio: false,
        injectFontCss: false,
        background: "transparent",
        controls: false,
        initialWidth: host.clientWidth,
        initialHeight: host.clientHeight,
        fitView: true,
        minZoom: 0.05,
        maxZoom: 4,
        onInitialized: connectViewport(host, signal),
        pannable: true,
        zoomable: true,
        reactFlowProps: { panOnDrag: true, panOnScroll: true, zoomOnScroll: false, zoomOnPinch: true },
        ...interactionProps(onActivate),
        children: createElement("style", null, canvasStyles),
      }),
    ),
  );
  disposeOnRemoval(host, signal, root);
}

export default ((_, source, _dispatch, options) => {
  const host = document.createElement("div");
  const fallback = document.createElement("pre");
  fallback.textContent = source;
  host.append(fallback);
  if (!options?.invoke || !options.signal) return host;
  const { invoke, signal } = options;
  void likec4PreviewOperation
    .call({ invoke: (name, input) => invoke(name, input, signal) }, { source })
    .then((result) => {
      const layout = modelOf(result);
      if (!layout || signal.aborted || !host.isConnected) return;
      const theme = document.documentElement.dataset["theme"];
      const dark = theme === "dark" || (theme !== "light" && matchMedia("(prefers-color-scheme: dark)").matches);
      host.className = "dg-likec4-view";
      host.dataset.nativeDiagramViewport = "";
      mountLikeC4(host, layout, dark, options.onActivate, signal);
    })
    .catch(() => undefined);
  return host;
}) satisfies UiSlots["renderer"];
