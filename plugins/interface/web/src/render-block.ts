import type { Renderer, UiContribution, UiSlots } from "@madarch/contract-ui";
import { element } from "./dom-host.ts";

export type RendererLoader = () => Promise<UiSlots["renderer"] | undefined>;

export type RendererContribution = UiContribution & {
  readonly slot: "renderer";
  readonly render?: UiSlots["renderer"];
  readonly load?: RendererLoader;
};

export interface RendererEntry {
  render?: UiSlots["renderer"];
  pending?: Promise<UiSlots["renderer"] | undefined> | undefined;
  readonly load?: RendererLoader;
}

export function addRenderer(renderers: Map<string, RendererEntry>, item: RendererContribution): void {
  if (!item.render && !item.load) return;
  const entry: RendererEntry = {
    ...(item.render ? { render: item.render } : {}),
    ...(item.load ? { load: item.load } : {}),
  };
  for (const format of item.formats ?? []) {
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

function renderSafely(render: UiSlots["renderer"], format: string, source: string, dispatch: Renderer): HTMLElement {
  try {
    return render(format, source, dispatch);
  } catch {
    return element("pre", source);
  }
}

export function makeRenderBlock(renderers: ReadonlyMap<string, RendererEntry>): Renderer {
  const dispatch: Renderer = (format, source) => {
    const entry = renderers.get(format);
    if (!entry) return element("pre", source);
    if (entry.render) return renderSafely(entry.render, format, source, dispatch);
    const placeholder = element("pre", source);
    void loadRenderer(entry).then((render) => {
      if (!render || !placeholder.isConnected) return;
      placeholder.replaceWith(renderSafely(render, format, source, dispatch));
    });
    return placeholder;
  };
  return dispatch;
}
