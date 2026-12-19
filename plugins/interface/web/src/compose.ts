import type { OperationDescriptor } from "@madarch/contract-operations";
import {
  alert,
  element,
  record,
  type Renderer,
  type UiComponentContext,
  type UiComponentNode,
  type UiComponentRender,
  type UiDataBinding,
  type UiPageDefinition,
  type UiSlots,
} from "@madarch/contract-ui";

const MAX_COMPOSE_DEPTH = 16;

export interface PageEntry {
  readonly page: UiPageDefinition;
  readonly render?: UiSlots["page.v1"];
}

interface ComposeEnv {
  readonly components: ReadonlyMap<string, UiComponentRender>;
  readonly renderBlock: Renderer;
  readonly operations: readonly OperationDescriptor[];
  readonly invoke: UiComponentContext["invoke"];
  readonly signal: AbortSignal;
}

const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function selectPath(value: unknown, path?: string): unknown {
  if (!path) return value;
  let current: unknown = value;
  for (const part of path.split(".")) {
    if (!part || UNSAFE_KEYS.has(part)) return undefined;
    const obj = record(current);
    if (!obj || !Object.hasOwn(obj, part)) return undefined;
    current = obj[part];
  }
  return current;
}

async function resolveBinding(
  binding: UiDataBinding,
  env: ComposeEnv,
  signal: AbortSignal,
): Promise<{ readonly data?: unknown; readonly error?: string }> {
  if (!env.operations.some((op) => op.name === binding.operation)) {
    return { error: "Component data unavailable." };
  }
  try {
    const raw = await env.invoke(binding.operation, binding.input ?? {}, signal);
    return { data: selectPath(raw, binding.select) };
  } catch {
    return { error: "Component data unavailable." };
  }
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

async function renderChildren(
  node: UiComponentNode,
  env: ComposeEnv,
  signal: AbortSignal,
  depth: number,
  active: ReadonlySet<string>,
): Promise<HTMLElement[] | undefined> {
  if (!node.children?.length) return undefined;
  const next = new Set(active);
  next.add(node.instanceId);
  return Promise.all(node.children.map((child) => renderNode(child, env, signal, depth + 1, next)));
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
    renderBlock: env.renderBlock,
    renderComponent: (child, childSignal) => renderNode(child, env, childSignal ?? signal, depth + 1, next),
    ...(resolved.data !== undefined ? { data: resolved.data } : {}),
    ...(node.props !== undefined ? { props: node.props } : {}),
    ...(resolved.children !== undefined ? { children: resolved.children } : {}),
  };
}

async function invokeComponent(
  render: UiComponentRender,
  node: UiComponentNode,
  ctx: UiComponentContext,
): Promise<HTMLElement> {
  try {
    return tagInstance(await render(ctx), node);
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
  const bound = node.binding ? await resolveBinding(node.binding, env, signal) : {};
  if (bound.error) return { error: bound.error };
  const children = await renderChildren(node, env, signal, depth, active);
  return {
    ...(bound.data !== undefined ? { data: bound.data } : {}),
    ...(children !== undefined ? { children } : {}),
  };
}

export async function renderNode(
  node: UiComponentNode,
  env: ComposeEnv,
  signal: AbortSignal = env.signal,
  depth = 0,
  active: ReadonlySet<string> = new Set(),
): Promise<HTMLElement> {
  if (depth > MAX_COMPOSE_DEPTH || active.has(node.instanceId)) {
    return wrapAlert(node, "Component nesting limit reached.");
  }
  const render = env.components.get(node.componentId);
  if (!render) return wrapAlert(node, `Component unavailable: ${node.componentId}`);
  const resolved = await prepareResolved(node, env, signal, depth, active);
  if (resolved.error) return wrapAlert(node, resolved.error);
  return invokeComponent(render, node, buildContext(node, env, signal, depth, active, resolved));
}

export async function renderPage(entry: PageEntry, env: ComposeEnv): Promise<HTMLElement> {
  const renderChild: UiComponentContext["renderComponent"] = (node, sig) => renderNode(node, env, sig ?? env.signal);
  if (entry.render) {
    const custom = await entry.render(entry.page, renderChild);
    custom.dataset.pageId = entry.page.id;
    return custom;
  }
  const container = element("div", undefined, "ui-page");
  container.dataset.pageId = entry.page.id;
  if (entry.page.title) container.append(element("h1", entry.page.title));
  const nodes = await Promise.all(entry.page.nodes.map((node) => renderNode(node, env)));
  container.append(...nodes);
  return container;
}
