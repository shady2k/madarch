import { screenInspectionEnabled } from "./screen-inspection.tsx";
import type { Renderer, UiContribution, UiRenderOptions, UiSlots } from "@madarch/contract-ui";
import { element } from "./dom-host.ts";

type RendererLoader = () => Promise<UiSlots["renderer"] | undefined>;

export interface RendererContribution {
  readonly slot: "renderer";
  // Asset slots share a single contract member. Narrow its slot to the renderer route.
  readonly declaration: Extract<UiContribution, { readonly url: string }> & { readonly slot: "renderer" };
  readonly handler: { readonly render?: UiSlots["renderer"]; readonly load?: RendererLoader };
}

export interface RendererEntry {
  render?: UiSlots["renderer"];
  pending?: Promise<UiSlots["renderer"] | undefined> | undefined;
  readonly load?: RendererLoader;
}

export function addRenderer(
  renderers: Map<string, RendererEntry>,
  { declaration, handler }: RendererContribution,
): void {
  if (!handler.render && !handler.load) return;
  const entry: RendererEntry = { ...handler };
  for (const format of declaration.formats ?? []) {
    if (!renderers.has(format)) renderers.set(format, entry);
  }
}

function loadRenderer(entry: RendererEntry): Promise<UiSlots["renderer"] | undefined> {
  if (entry.render) return Promise.resolve(entry.render);
  if (entry.pending) return entry.pending;
  if (!entry.load) return Promise.resolve(undefined);
  entry.pending = entry
    .load()
    .then((fn) => {
      if (typeof fn === "function") entry.render = fn;
      return entry.render;
    })
    .catch(() => undefined)
    .finally(() => {
      entry.pending = undefined;
    });
  return entry.pending;
}

function renderSafely(
  render: UiSlots["renderer"],
  format: string,
  source: string,
  dispatch: Renderer,
  options?: UiRenderOptions,
): HTMLElement {
  try {
    const result = render(format, source, dispatch, options);
    if (screenInspectionEnabled()) result.dataset["uiRenderer"] = format;
    return result;
  } catch {
    return element("pre", source);
  }
}

export function makeRenderBlock(renderers: ReadonlyMap<string, RendererEntry>): Renderer {
  const dispatch: Renderer = (format, source, options) => {
    const entry = renderers.get(format);
    if (!entry) return element("pre", source);
    if (entry.render) return renderSafely(entry.render, format, source, dispatch, options);
    const placeholder = element("pre", source);
    void loadRenderer(entry).then((render) => {
      if (!render || !placeholder.isConnected || renderers.get(format) !== entry) return;
      placeholder.replaceWith(renderSafely(render, format, source, dispatch, options));
    });
    return placeholder;
  };
  return dispatch;
}
