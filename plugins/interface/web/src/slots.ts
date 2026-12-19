import { element, type Renderer, type UiContribution, type UiSlots } from "@madarch/contract-ui";

type ViewSlots = Omit<UiSlots, "renderer.v1">;
type BrowserContribution = {
  [K in keyof UiSlots]: UiContribution & { readonly slot: K; readonly render: UiSlots[K] };
}[keyof UiSlots];

function renderBlock(renderers: ReadonlyMap<string, UiSlots["renderer.v1"]>): Renderer {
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

export function loadSlots(contributions: readonly BrowserContribution[]) {
  const renderers = new Map<string, UiSlots["renderer.v1"]>();
  const views: { -readonly [K in keyof ViewSlots]?: ViewSlots[K] } = {};
  for (const item of contributions) {
    if (item.slot === "renderer.v1") {
      for (const format of item.formats ?? []) renderers.set(format, item.render);
    } else {
      Object.assign(views, { [item.slot]: item.render });
    }
  }
  return { views, renderBlock: renderBlock(renderers) };
}
