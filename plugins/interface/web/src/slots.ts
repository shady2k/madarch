import { t } from "./messages.ts";
import type { OperationDescriptor } from "@madarch/contract-operations";
import {
  hashHref,
  type Renderer,
  type UiComponentContext,
  type UiComponentNode,
  type UiContribution,
  type UiPageDefaultRule,
  type UiSlots,
} from "@madarch/contract-ui";
import { selectPath } from "./binding.ts";
import { renderNode, renderPage, type ComponentEntry, type ComposeEnv, type PageEntry } from "./compose.ts";
import { alert, element } from "./dom-host.ts";
import { createComponentLookup } from "./react-registry.tsx";

export type BrowserContribution =
  | (UiContribution & { readonly slot: "renderer"; readonly render: UiSlots["renderer"] })
  | (UiContribution & { readonly slot: "component"; readonly render: UiSlots["component"] })
  | (UiContribution & { readonly slot: "page"; readonly render?: UiSlots["page"] })
  | (UiContribution & { readonly slot: "theme"; readonly render?: UiSlots["theme"] });

type NavPages = NonNullable<UiComponentContext["pages"]>;

interface RenderExtra {
  readonly route?: readonly string[];
  readonly pages?: NavPages;
  readonly reload?: () => void;
}

type Ops = readonly OperationDescriptor[];
type Invoke = UiComponentContext["invoke"];

function makeRenderBlock(renderers: ReadonlyMap<string, UiSlots["renderer"]>): Renderer {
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
  renderers: Map<string, UiSlots["renderer"]>,
  item: Extract<BrowserContribution, { slot: "renderer" }>,
): void {
  for (const format of item.formats ?? []) {
    if (!renderers.has(format)) renderers.set(format, item.render);
  }
}

function addPage(pages: Map<string, PageEntry>, item: Extract<BrowserContribution, { slot: "page" }>): void {
  if (!item.pageId || !item.page || pages.has(item.pageId)) return;
  pages.set(item.pageId, {
    pageId: item.pageId,
    page: item.page,
    ...(item.render ? { render: item.render } : {}),
    ...(item.framework ? { framework: item.framework } : {}),
  });
}

function addComponent(
  components: Map<string, ComponentEntry>,
  item: Extract<BrowserContribution, { slot: "component" }>,
): void {
  if (!item.componentId) return;
  if (components.has(item.componentId)) throw new Error(`Duplicate UI componentId: ${item.componentId}`);
  components.set(item.componentId, { render: item.render, framework: item.framework ?? "dom" });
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

async function resolveRouteEntry(
  pages: ReadonlyMap<string, PageEntry>,
  parts: readonly string[],
  env: ComposeEnv,
): Promise<PageEntry | undefined> {
  const [head, second] = parts;
  if (head === "page" && second) return pages.get(second);
  return head ? matchRoutePage(pages, parts) : pickDefaultPage(pages, env);
}

async function resolveRoute(
  pages: ReadonlyMap<string, PageEntry>,
  parts: readonly string[],
  env: ComposeEnv,
): Promise<HTMLElement> {
  const matched = await resolveRouteEntry(pages, parts, env);
  return matched ? renderPage(matched, env) : alert(t("page-unavailable"));
}

function collectRegistry(contributions: readonly BrowserContribution[]) {
  const renderers = new Map<string, UiSlots["renderer"]>();
  const components = new Map<string, ComponentEntry>();
  const pages = new Map<string, PageEntry>();
  for (const item of contributions) {
    if (item.slot === "renderer") addRenderer(renderers, item);
    else if (item.slot === "page") addPage(pages, item);
    else if (item.slot === "component") addComponent(components, item);
  }
  return { components, pages, renderBlock: makeRenderBlock(renderers) };
}

function collectNavPages(pages: ReadonlyMap<string, PageEntry>): NavPages {
  const seen = new Set<string>();
  const navPages: { readonly pageId: string; readonly href: string; readonly page: PageEntry["page"] }[] = [];
  for (const entry of pages.values()) {
    const prefix = entry.page.route?.prefix;
    if (!prefix || seen.has(prefix) || matchRoutePage(pages, [prefix]) !== entry) continue;
    seen.add(prefix);
    navPages.push({ pageId: entry.pageId, href: hashHref(prefix), page: entry.page });
  }
  return navPages;
}

export function loadSlots(contributions: readonly BrowserContribution[]) {
  const { components, pages, renderBlock } = collectRegistry(contributions);
  const component = createComponentLookup(components);
  const navPages = collectNavPages(pages);
  const envFor = (operations: Ops, invoke: Invoke, signal: AbortSignal, extra?: RenderExtra): ComposeEnv => ({
    components,
    component,
    renderBlock,
    operations,
    invoke,
    signal,
    pages: extra?.pages ?? navPages,
    ...extra,
  });
  return {
    components,
    component,
    pages,
    navPages,
    renderBlock,
    envFor,
    renderComponent: (node: UiComponentNode, ops: Ops, invoke: Invoke, signal: AbortSignal, extra?: RenderExtra) =>
      renderNode(node, envFor(ops, invoke, signal, extra)),
    renderPage: (pageId: string, ops: Ops, invoke: Invoke, signal: AbortSignal, extra?: RenderExtra) => {
      const entry = pages.get(pageId);
      return entry ? renderPage(entry, envFor(ops, invoke, signal, extra)) : undefined;
    },
    resolveRouteEntry: (parts: readonly string[], ops: Ops, invoke: Invoke, signal: AbortSignal, extra?: RenderExtra) =>
      resolveRouteEntry(pages, parts, envFor(ops, invoke, signal, extra)),
    resolveRoutePage: (parts: readonly string[], ops: Ops, invoke: Invoke, signal: AbortSignal, extra?: RenderExtra) =>
      resolveRoute(pages, parts, envFor(ops, invoke, signal, extra)),
  };
}
