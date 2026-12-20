import type { OperationDescriptor } from "@madarch/contract-operations";
import type {
  Renderer,
  UiComponentContext,
  UiComponentNode,
  UiComponentRegion,
  UiContribution,
  UiPageDefaultRule,
  UiSlots,
} from "@madarch/contract-ui";
import { selectPath } from "./binding.ts";
import { renderNode, renderPage, type ComponentEntry, type ComposeEnv, type PageEntry } from "./compose.ts";
import { alert, element } from "./dom-host.ts";

type BrowserContribution =
  | (UiContribution & { readonly slot: "renderer.v1"; readonly render: UiSlots["renderer.v1"] })
  | (UiContribution & { readonly slot: "component.v1"; readonly render: UiSlots["component.v1"] })
  | (UiContribution & { readonly slot: "page.v1"; readonly render?: UiSlots["page.v1"] })
  | (UiContribution & { readonly slot: "theme.v1"; readonly render?: UiSlots["theme.v1"] });

interface RenderExtra {
  readonly route?: readonly string[];
  readonly reload?: () => void;
}

type Ops = readonly OperationDescriptor[];
type Invoke = UiComponentContext["invoke"];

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
  regions: Map<UiComponentRegion, string[]>,
  item: Extract<BrowserContribution, { slot: "component.v1" }>,
): void {
  if (!item.componentId || components.has(item.componentId)) return;
  components.set(item.componentId, { render: item.render, framework: item.framework ?? "dom" });
  if (!item.region) return;
  const list = regions.get(item.region) ?? [];
  list.push(item.componentId);
  regions.set(item.region, list);
}

async function matchesDefaultRule(rule: UiPageDefaultRule, env: ComposeEnv): Promise<boolean> {
  if (!rule.when) return true;
  const { operation, input, select, exists } = rule.when;
  if (!env.operations.some((op) => op.name === operation)) return false;
  const result = await env.invoke(operation, input ?? {}, env.signal).catch(() => undefined);
  return Boolean(selectPath(result, select)) === (exists ?? true);
}

async function pickDefaultPage(pages: ReadonlyMap<string, PageEntry>, env: ComposeEnv): Promise<PageEntry | undefined> {
  const candidates = [...pages.values()]
    .filter((entry) => entry.page.defaultRoute !== undefined)
    .sort((a, b) => (b.page.defaultRoute?.priority ?? 0) - (a.page.defaultRoute?.priority ?? 0));
  for (const entry of candidates) {
    if (entry.page.defaultRoute && (await matchesDefaultRule(entry.page.defaultRoute, env))) return entry;
  }
  return pages.values().next().value;
}

function matchRoutePage(pages: ReadonlyMap<string, PageEntry>, parts: readonly string[]): PageEntry | undefined {
  const prefix = parts[0];
  if (!prefix) return undefined;
  for (const entry of pages.values()) {
    const rule = entry.page.route;
    if (rule?.prefix === prefix && (rule.arity === undefined || rule.arity === parts.length)) return entry;
  }
  return undefined;
}

async function resolveRoute(
  pages: ReadonlyMap<string, PageEntry>,
  parts: readonly string[],
  env: ComposeEnv,
): Promise<HTMLElement> {
  const [head, second] = parts;
  if (head === "page" && second) {
    const direct = pages.get(second);
    return direct ? renderPage(direct, env) : alert("Page unavailable.");
  }
  const matched = head ? matchRoutePage(pages, parts) : await pickDefaultPage(pages, env);
  return matched ? renderPage(matched, env) : alert("Page unavailable.");
}

function renderRegionNodes(
  regions: ReadonlyMap<UiComponentRegion, string[]>,
  region: UiComponentRegion,
  env: ComposeEnv,
): Promise<HTMLElement[]> {
  const ids = regions.get(region) ?? [];
  return Promise.all(ids.map((id, i) => renderNode({ componentId: id, instanceId: `${region}-${String(i)}` }, env)));
}

function collectRegistry(contributions: readonly BrowserContribution[]) {
  const renderers = new Map<string, UiSlots["renderer.v1"]>();
  const components = new Map<string, ComponentEntry>();
  const regions = new Map<UiComponentRegion, string[]>();
  const pages = new Map<string, PageEntry>();
  for (const item of contributions) {
    if (item.slot === "renderer.v1") addRenderer(renderers, item);
    else if (item.slot === "page.v1") addPage(pages, item);
    else if (item.slot === "component.v1") addComponent(components, regions, item);
  }
  return { components, regions, pages, renderBlock: makeRenderBlock(renderers) };
}

export function loadSlots(contributions: readonly BrowserContribution[]) {
  const { components, regions, pages, renderBlock } = collectRegistry(contributions);
  const envFor = (operations: Ops, invoke: Invoke, signal: AbortSignal, extra?: RenderExtra): ComposeEnv => ({
    components,
    renderBlock,
    operations,
    invoke,
    signal,
    ...extra,
  });
  return {
    components,
    regions,
    pages,
    renderBlock,
    renderComponent: (node: UiComponentNode, ops: Ops, invoke: Invoke, signal: AbortSignal, extra?: RenderExtra) =>
      renderNode(node, envFor(ops, invoke, signal, extra)),
    renderPage: (pageId: string, ops: Ops, invoke: Invoke, signal: AbortSignal, extra?: RenderExtra) => {
      const entry = pages.get(pageId);
      return entry ? renderPage(entry, envFor(ops, invoke, signal, extra)) : undefined;
    },
    resolveRoutePage: (parts: readonly string[], ops: Ops, invoke: Invoke, signal: AbortSignal, extra?: RenderExtra) =>
      resolveRoute(pages, parts, envFor(ops, invoke, signal, extra)),
    renderRegion: (region: UiComponentRegion, ops: Ops, invoke: Invoke, signal: AbortSignal, extra?: RenderExtra) =>
      renderRegionNodes(regions, region, envFor(ops, invoke, signal, extra)),
  };
}
