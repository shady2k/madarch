import type { UiSlots } from "@madarch/contract-ui";
import { LikeC4Model } from "@likec4/core/model";
import { LikeC4ModelProvider, ReactLikeC4, type LikeC4DiagramProps } from "likec4/react";
import { createElement } from "react";
import { createRoot } from "react-dom/client";

function modelOf(result: unknown) {
  const reply = result as { status?: unknown; model?: { views?: Record<string, unknown> } } | null;
  if (reply?.status !== "ok" || !reply.model?.views) return undefined;
  const views = reply.model.views;
  const view = Object.hasOwn(views, "index") ? views["index"] : Object.values(views)[0];
  return isView(view)
    ? { model: LikeC4Model.create(reply.model as Parameters<typeof LikeC4Model.create>[0]), viewId: view.id }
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

export default ((_, source, _dispatch, options) => {
  const host = document.createElement("div");
  const fallback = document.createElement("pre");
  fallback.textContent = source;
  host.append(fallback);
  if (!options?.invoke || !options.signal) return host;
  const { invoke, signal } = options;
  void invoke("likec4.preview", { source }, signal)
    .then((result) => {
      const layout = modelOf(result);
      if (!layout || signal.aborted || !host.isConnected) return;
      const theme = document.documentElement.dataset["theme"];
      const dark = theme === "dark" || (theme !== "light" && matchMedia("(prefers-color-scheme: dark)").matches);
      host.className = "block h-[65vh] w-full";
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
          }),
        ),
      );
      disposeOnRemoval(host, signal, root);
    })
    .catch(() => undefined);
  return host;
}) satisfies UiSlots["renderer"];
