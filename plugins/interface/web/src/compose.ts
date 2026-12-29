import { screenAttributes, screenComponent } from "./screen-inspection.tsx";
import { subscribeEvent } from "./event-client.ts";
import { t } from "./messages.ts";
import type { OperationDescriptor } from "@madarch/contract-operations";
import type {
  Renderer,
  UiComponentContext,
  UiComponentNode,
  UiComponentRender,
  UiFramework,
  UiPageDefinition,
  UiReactComponent,
  UiReactPageComponent,
  UiSlots,
} from "@madarch/contract-ui";
import { resolveBinding } from "./binding.ts";
import { alert, element } from "./dom-host.ts";
import { mountReactComponent, mountReactPage } from "./react-mount.tsx";
import { resolveRendererComponent, type ComponentEntry } from "./react-registry.tsx";

export type { ComponentEntry };
export const MAX_COMPOSE_DEPTH = 16;

export interface PageEntry {
  readonly pageId: string;
  readonly page: UiPageDefinition;
  readonly render?: UiSlots["page"];
  readonly framework?: UiFramework;
}

export interface ComposeEnv {
  readonly components: ReadonlyMap<string, ComponentEntry>;
  readonly component: UiComponentContext["component"];
  readonly renderBlock: Renderer;
  readonly operations: readonly OperationDescriptor[];
  readonly invoke: UiComponentContext["invoke"];
  readonly signal: AbortSignal;
  readonly route?: readonly string[];
  readonly activeTarget?: UiComponentContext["activeTarget"];
  readonly activeTab?: UiComponentContext["activeTab"];
  readonly tabState?: UiComponentContext["tabState"];
  readonly setTabState?: UiComponentContext["setTabState"];
  readonly navigation?: UiComponentContext["navigation"];
  readonly objectRouteAvailable?: boolean | undefined;
  readonly pages?: UiComponentContext["pages"];
  readonly reload?: () => void;
  readonly setPageTitle?: UiComponentContext["setPageTitle"];
  readonly clearPageTitle?: UiComponentContext["clearPageTitle"];
  readonly scroll?: UiComponentContext["scroll"];
  readonly rendererFormats?: ReadonlySet<string>;
  readonly objectExtensions?: UiComponentContext["objectExtensions"];
  readonly objectCardOptions?: UiComponentContext["objectCardOptions"];
  readonly roles?: UiComponentContext["roles"];
  readonly discoveryCurrent?: boolean;
  readonly invalidateDiscovery?: () => void;
}

function wrapAlert(node: UiComponentNode, message: string): HTMLElement {
  const box = element("div", undefined, "ui-component-error");
  box.dataset.componentId = node.componentId;
  box.dataset.instanceId = node.instanceId;
  box.append(alert(message));
  return box;
}
function tagInstance(el: HTMLElement, node: UiComponentNode): HTMLElement {
  el.dataset.componentId = node.componentId;
  el.dataset.instanceId = node.instanceId;
  return el;
}
export async function renderNodeChildren(
  node: UiComponentNode,
  env: ComposeEnv,
  signal: AbortSignal,
  depth: number,
  active: ReadonlySet<string>,
): Promise<HTMLElement[] | undefined> {
  if (!node.children?.length) return undefined;
  const next = new Set([...active, node.instanceId]);
  return Promise.all(node.children.map((child) => renderNode(child, env, signal, depth + 1, next)));
}
const EXTRA_KEYS = [
  "route",
  "activeTarget",
  "activeTab",
  "tabState",
  "setTabState",
  "pages",
  "navigation",
  "objectRouteAvailable",
  "reload",
  "setPageTitle",
  "clearPageTitle",
  "rendererFormats",
  "roles",
  "scroll",
] as const;
function envExtras(env: ComposeEnv): Partial<UiComponentContext> {
  const out: Record<string, unknown> = {};
  for (const key of EXTRA_KEYS) if (env[key] !== undefined) out[key] = env[key];
  return out as Partial<UiComponentContext>;
}
function buildContext(
  node: UiComponentNode,
  env: ComposeEnv,
  signal: AbortSignal,
  depth: number,
  active: ReadonlySet<string>,
  resolved: { readonly data?: unknown; readonly children?: readonly HTMLElement[] },
): UiComponentContext {
  const next = new Set(active);
  next.add(node.instanceId);
  return {
    instanceId: node.instanceId,
    componentId: node.componentId,
    operations: env.operations,
    invoke: env.invoke,
    signal,
    subscribeEvent,
    renderBlock: env.renderBlock,
    renderComponent: (child, sig) => renderNode(child, env, sig ?? signal, depth + 1, next),
    component: env.component,
    hasReactComponent: (id) => env.components.get(id)?.framework === "react",
    dataRenderer: (format, version) => resolveRendererComponent(env.components, env.component, format, version),
    ...envExtras(env),
    ...(resolved.data !== undefined ? { data: resolved.data } : {}),
    ...(node.props !== undefined ? { props: node.props } : {}),
    ...(resolved.children !== undefined ? { children: resolved.children } : {}),
  };
}
async function invokeComponent(entry: ComponentEntry, node: UiComponentNode, ctx: UiComponentContext) {
  try {
    const el =
      entry.framework === "react"
        ? mountReactComponent(entry.render as UiReactComponent, ctx)
        : await (entry.render as UiComponentRender)(ctx);
    if (screenComponent(node.componentId)) {
      for (const [key, value] of Object.entries(screenAttributes(node.componentId, node.props ?? {}))) {
        el.setAttribute(key, value);
      }
    }
    return tagInstance(el, node);
  } catch {
    return wrapAlert(node, `Component failed: ${node.componentId}`);
  }
}
async function prepareResolved(
  node: UiComponentNode,
  env: ComposeEnv,
  signal: AbortSignal,
  depth: number,
  active: ReadonlySet<string>,
): Promise<{ readonly data?: unknown; readonly children?: readonly HTMLElement[]; readonly error?: string }> {
  const bound = node.binding ? await resolveBinding(node.binding, env.operations, env.invoke, signal) : {};
  if (bound.error) return { error: bound.error };
  const children = await renderNodeChildren(node, env, signal, depth, active);
  return {
    ...(bound.data !== undefined ? { data: bound.data } : {}),
    ...(children !== undefined ? { children } : {}),
  };
}
function nodeCancelled(signal: AbortSignal): boolean {
  return signal.aborted;
}

async function renderAvailableNode(
  entry: ComponentEntry,
  node: UiComponentNode,
  env: ComposeEnv,
  signal: AbortSignal,
  depth: number,
  active: ReadonlySet<string>,
): Promise<HTMLElement> {
  if (nodeCancelled(signal)) return element("div");
  const resolved = await prepareResolved(node, env, signal, depth, active);
  if (nodeCancelled(signal)) return element("div");
  if (resolved.error) return wrapAlert(node, resolved.error);
  return invokeComponent(entry, node, buildContext(node, env, signal, depth, active, resolved));
}

export async function renderNode(
  node: UiComponentNode,
  env: ComposeEnv,
  signal: AbortSignal = env.signal,
  depth = 0,
  active: ReadonlySet<string> = new Set(),
): Promise<HTMLElement> {
  if (depth > MAX_COMPOSE_DEPTH || active.has(node.instanceId)) return wrapAlert(node, t("nesting-limit"));
  const entry = env.components.get(node.componentId);
  if (!entry) return wrapAlert(node, `Component unavailable: ${node.componentId}`);
  return renderAvailableNode(entry, node, env, signal, depth, active);
}
type DomPageRender = (
  p: UiPageDefinition,
  r: UiComponentContext["renderComponent"],
) => HTMLElement | Promise<HTMLElement>;
export async function renderPage(entry: PageEntry, env: ComposeEnv): Promise<HTMLElement> {
  const renderChild: UiComponentContext["renderComponent"] = (node, sig) => renderNode(node, env, sig ?? env.signal);
  if (entry.render) {
    try {
      return entry.framework === "react"
        ? mountReactPage(entry.render as UiReactPageComponent, entry.page, renderChild)
        : await (entry.render as DomPageRender)(entry.page, renderChild);
    } catch {
      return alert(`Page failed: ${entry.page.id}`);
    }
  }
  const container = element("div", undefined, "ui-page");
  container.dataset.pageId = entry.page.id;
  container.append(...(await Promise.all(entry.page.nodes.map((node) => renderNode(node, env, env.signal)))));
  return container;
}
