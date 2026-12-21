import { t } from "./messages.ts";
import type { OperationDescriptor } from "@madarch/contract-operations";
import {
  hashHref,
  type UiComponentContext,
  type UiComponentNode,
  type UiContribution,
  type UiPageDefaultRule,
  type UiSlots,
} from "@madarch/contract-ui";
import { selectPath } from "./binding.ts";
import {
  renderNode,
  renderPage as renderPageEntry,
  type ComponentEntry,
  type ComposeEnv,
  type PageEntry,
} from "./compose.ts";
import { alert } from "./dom-host.ts";
import * as reg from "./react-registry.tsx";
import { addRenderer, makeRenderBlock, type RendererContribution, type RendererEntry } from "./render-block.ts";

export type BrowserContribution =
  | RendererContribution
  | (UiContribution & { readonly slot: "component"; readonly render: UiSlots["component"] })
  | (UiContribution & { readonly slot: "page"; readonly render?: UiSlots["page"] })
  | (UiContribution & { readonly slot: "theme"; readonly render?: UiSlots["theme"] });

type NavPages = NonNullable<UiComponentContext["pages"]>;
type RenderExtra = { readonly route?: readonly string[]; readonly pages?: NavPages; readonly reload?: () => void };
type Ops = readonly OperationDescriptor[];
type Invoke = UiComponentContext["invoke"];
type EnvFn = (o: Ops, i: Invoke, s: AbortSignal, e?: RenderExtra) => ComposeEnv;

const toPage = (item: Extract<BrowserContribution, { slot: "page" }>): PageEntry | undefined =>
  item.pageId && item.page && (item.render === undefined || typeof item.render === "function")
    ? {
        pageId: item.pageId,
        page: item.page,
        ...(item.render ? { render: item.render } : {}),
        ...(item.framework ? { framework: item.framework } : {}),
      }
    : undefined;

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
  return [...pages.values()].find(
    (e) => e.page.route?.prefix === prefix && (e.page.route.arity === undefined || e.page.route.arity === parts.length),
  );
}

async function resolveRouteEntry(pages: ReadonlyMap<string, PageEntry>, parts: readonly string[], env: ComposeEnv) {
  const [head, second] = parts;
  if (head === "page" && second) return pages.get(second);
  return head ? matchRoutePage(pages, parts) : pickDefaultPage(pages, env);
}

type CMap = Map<string, ComponentEntry>;
type PMap = Map<string, PageEntry>;
type RMap = Map<string, RendererEntry>;

function registerItem(item: BrowserContribution, components: CMap, pages: PMap, renderers: RMap): void {
  if (item.slot === "renderer") addRenderer(renderers, item);
  else if (item.slot === "component") reg.addUniqueComponent(components, item.componentId, item.render, item.framework);
  else if (item.slot === "page") {
    const entry = toPage(item);
    if (entry && !pages.has(entry.pageId)) pages.set(entry.pageId, entry);
  }
}

function collectRegistry(contributions: readonly BrowserContribution[]) {
  const renderers = new Map<string, RendererEntry>();
  const components = new Map<string, ComponentEntry>();
  const pages = new Map<string, PageEntry>();
  for (const item of contributions) registerItem(item, components, pages, renderers);
  return { components, pages, renderers, renderBlock: makeRenderBlock(renderers) };
}

function collectNavPages(pages: ReadonlyMap<string, PageEntry>): NavPages {
  const seen = new Set<string>();
  const out: { readonly pageId: string; readonly href: string; readonly page: PageEntry["page"] }[] = [];
  for (const e of pages.values()) {
    const p = e.page.route?.prefix;
    if (p && !seen.has(p) && matchRoutePage(pages, [p]) === e) {
      seen.add(p);
      out.push({ pageId: e.pageId, href: hashHref(p), page: e.page });
    }
  }
  return out;
}

function applyOne(item: BrowserContribution, registry: reg.ComponentRegistry, pages: PMap, renderers: RMap): boolean {
  if (item.slot === "component")
    return (reg.applyComponentSlot(registry, item.componentId, item.render, item.framework), false);
  if (item.slot === "renderer") {
    for (const fmt of item.formats ?? []) renderers.delete(fmt);
    addRenderer(renderers, item);
    return false;
  }
  const entry = item.slot === "page" ? toPage(item) : undefined;
  if (!entry) return false;
  pages.set(entry.pageId, entry);
  return true;
}

function routeMethods(pages: ReadonlyMap<string, PageEntry>, envFor: EnvFn) {
  return {
    renderComponent: (n: UiComponentNode, o: Ops, i: Invoke, s: AbortSignal, e?: RenderExtra) =>
      renderNode(n, envFor(o, i, s, e)),
    renderPage: (id: string, o: Ops, i: Invoke, s: AbortSignal, e?: RenderExtra) => {
      const entry = pages.get(id);
      return entry ? renderPageEntry(entry, envFor(o, i, s, e)) : undefined;
    },
    resolveRouteEntry: (p: readonly string[], o: Ops, i: Invoke, s: AbortSignal, e?: RenderExtra) =>
      resolveRouteEntry(pages, p, envFor(o, i, s, e)),
    resolveRoutePage: async (p: readonly string[], o: Ops, i: Invoke, s: AbortSignal, e?: RenderExtra) => {
      const env = envFor(o, i, s, e);
      const matched = await resolveRouteEntry(pages, p, env);
      return matched ? renderPageEntry(matched, env) : alert(t("page-unavailable"));
    },
  };
}

export function loadSlots(contributions: readonly BrowserContribution[]) {
  const { components, pages, renderers, renderBlock } = collectRegistry(contributions);
  const registry = reg.createComponentRegistry(components);
  const component = reg.createComponentLookup(components, registry);
  const pageBus = reg.createVersionBus();
  let navPages = collectNavPages(pages);
  const envFor: EnvFn = (operations, invoke, signal, extra) => ({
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
    renderBlock,
    envFor,
    subscribePages: pageBus.subscribe,
    pagesVersion: pageBus.version,
    get navPages() {
      return navPages;
    },
    update: (changed: readonly BrowserContribution[]) => {
      if (!changed.reduce((hit, item) => applyOne(item, registry, pages, renderers) || hit, false)) return;
      navPages = collectNavPages(pages);
      pageBus.bump();
    },
    ...routeMethods(pages, envFor),
  };
}
