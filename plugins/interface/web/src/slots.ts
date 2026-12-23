import type { BrowserContribution } from "./browser-contribution.ts";
export type { BrowserContribution } from "./browser-contribution.ts";
import { matchRoutePage, pageAllowed, resolveRouteEntry } from "./slot-routes.ts";
import { t } from "./messages.ts";
import type { OperationDescriptor } from "@madarch/contract-operations";
import { hashHref, type UiComponentContext, type UiComponentNode, type UiContribution } from "@madarch/contract-ui";
import { applySlotUpdate, type SlotUpdate, validExtension } from "./slot-update.ts";
import {
  renderNode,
  renderPage as renderPageEntry,
  type ComponentEntry,
  type ComposeEnv,
  type PageEntry,
} from "./compose.ts";
import { alert } from "./dom-host.ts";
import * as reg from "./react-registry.tsx";
import { rendererMetadata, sameRenders } from "./renderer-metadata.ts";
import { addRenderer, makeRenderBlock, type RendererEntry } from "./render-block.ts";

type NavPages = NonNullable<UiComponentContext["pages"]>;
type RenderExtra = Pick<ComposeEnv, "discoveryCurrent" | "invalidateDiscovery" | "scroll"> & {
  readonly route?: readonly string[];
  readonly pages?: NavPages;
  readonly reload?: () => void;
  readonly setPageTitle?: UiComponentContext["setPageTitle"];
};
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

type CMap = Map<string, ComponentEntry>;
type PMap = Map<string, PageEntry>;
type RMap = Map<string, RendererEntry>;

type ComponentSlot = Extract<BrowserContribution, { slot: "component" }>;
function hasComponentSlot(item: { readonly slot: UiContribution["slot"] }): item is ComponentSlot {
  return item.slot === "component";
}

function registerItem(item: BrowserContribution, components: CMap, pages: PMap, renderers: RMap): void {
  if (item.slot === "renderer") addRenderer(renderers, item);
  else if (hasComponentSlot(item) && item.componentId) {
    if (components.has(item.componentId)) throw new Error(`Duplicate UI componentId: ${item.componentId}`);
    components.set(item.componentId, componentEntry(item));
  } else if (item.slot === "page") {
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

function componentEntry(item: ComponentSlot): ComponentEntry {
  const metadata = rendererMetadata(item);
  return {
    render: item.render,
    framework: item.framework ?? "dom",
    ...(metadata ? { renders: metadata.renders } : {}),
  };
}

function updateComponent(item: ComponentSlot, registry: reg.ComponentRegistry) {
  if (!item.componentId || typeof item.render !== "function") return false;
  const previous = registry.get(item.componentId);
  const next = componentEntry(item);
  registry.set(item.componentId, next);
  return previous?.framework !== next.framework || !sameRenders(previous.renders, next.renders);
}

function applyOne(item: BrowserContribution, registry: reg.ComponentRegistry, pages: PMap, renderers: RMap): boolean {
  if (hasComponentSlot(item)) return updateComponent(item, registry);
  if (item.slot === "renderer") {
    for (const fmt of item.declaration.formats ?? []) renderers.delete(fmt);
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
      return entry && pageAllowed(entry, o) ? renderPageEntry(entry, envFor(o, i, s, e)) : undefined;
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
  const declarations = new Map(contributions.filter(validExtension).map((item) => [item.extensionId, item]));
  const extensions = () => [...declarations.values()].map(({ extensionId, extension }) => ({ extensionId, extension }));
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
    objectExtensions: extensions(),
    ...extra,
  });
  return {
    components,
    component,
    pages,
    renderBlock,
    dataRenderer: registry.dataRenderer,
    envFor,
    ...{ subscribePages: pageBus.subscribe, pagesVersion: pageBus.version },
    get navPages() {
      return navPages;
    },
    update: (batch: SlotUpdate | readonly BrowserContribution[], removed: SlotUpdate["removed"] = []) => {
      const update: SlotUpdate = "changed" in batch ? batch : { changed: batch, removed };
      const remove = { pages, renderers, declarations, registry };
      if (!applySlotUpdate(update, remove, (item) => applyOne(item, registry, pages, renderers))) return;
      navPages = collectNavPages(pages);
      pageBus.bump();
    },
    ...routeMethods(pages, envFor),
  };
}
