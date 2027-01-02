import { subscribeEvent } from "./event-client.ts";
import { useEffect, useState } from "react";
import type { OperationDescriptor } from "@madarch/contract-operations";
import type { JsonValue, UiComponentContext, UiComponentNode } from "@madarch/contract-ui";
import type { loadSlots } from "./slots.ts";
import { resolveRendererComponent } from "./react-registry.tsx";
import { resolveBinding } from "./binding.ts";
import { renderNode, renderNodeChildren, type ComposeEnv } from "./compose.ts";

function pickDefined<T extends object, K extends keyof T>(source: T, keys: readonly K[]): Partial<Pick<T, K>> {
  const out: Partial<Pick<T, K>> = {};
  for (const key of keys) if (source[key] !== undefined) out[key] = source[key];
  return out;
}

const ROOT_OPT_KEYS = [
  "navigation",
  "objectRouteAvailable",
  "activeTarget",
  "activeTab",
  "tabState",
  "setTabState",
  "setPageTitle",
  "clearPageTitle",
  "roles",
  "scroll",
  "discoveryCurrent",
] as const;

const EXT_CTX_KEYS = [
  "navigation",
  "objectRouteAvailable",
  "activeTarget",
  "activeTab",
  "tabState",
  "setTabState",
  "clearPageTitle",
  "rendererFormats",
  "objectExtensions",
  "objectCardOptions",
  "roles",
  "invalidateDiscovery",
  "discoveryCurrent",
  "scroll",
] as const;

type RootExtra = {
  readonly route: readonly string[];
  readonly activeTarget?: UiComponentContext["activeTarget"] | undefined;
  readonly activeTab?: UiComponentContext["activeTab"] | undefined;
  readonly tabState?: UiComponentContext["tabState"] | undefined;
  readonly setTabState?: UiComponentContext["setTabState"] | undefined;
  readonly navigation?: UiComponentContext["navigation"];
  readonly objectRouteAvailable?: boolean | undefined;
  readonly pages: NonNullable<UiComponentContext["pages"]>;
  readonly reload: () => void;
  readonly roles?: UiComponentContext["roles"] | undefined;
  readonly setPageTitle?: UiComponentContext["setPageTitle"] | undefined;
  readonly clearPageTitle?: UiComponentContext["clearPageTitle"] | undefined;
  readonly scroll?: UiComponentContext["scroll"] | undefined;
  readonly discoveryCurrent?: boolean | undefined;
};

export function buildRootContext(
  slots: ReturnType<typeof loadSlots>,
  rootComponentId: string,
  ops: { readonly operations: readonly OperationDescriptor[]; readonly signal: AbortSignal },
  invoke: UiComponentContext["invoke"],
  extra: RootExtra,
): UiComponentContext {
  const clean = pickDefined(extra, ROOT_OPT_KEYS) as Partial<UiComponentContext>;
  const base = { route: extra.route, pages: extra.pages, reload: extra.reload, ...clean };
  return {
    instanceId: "root",
    componentId: rootComponentId,
    operations: ops.operations,
    invoke,
    signal: ops.signal,
    subscribeEvent,
    renderBlock: slots.renderBlock,
    renderComponent: (node, sig) => slots.renderComponent(node, ops.operations, invoke, sig ?? ops.signal, base),
    component: slots.component,
    hasReactComponent: (id) => slots.components.get(id)?.framework === "react",
    ...base,
  };
}

export function buildNodeContext(
  node: UiComponentNode,
  env: ComposeEnv,
  depth: number,
  active: ReadonlySet<string>,
  resolved: { readonly data?: JsonValue; readonly children?: readonly HTMLElement[] },
): UiComponentContext {
  const next = new Set(active);
  next.add(node.instanceId);
  return {
    instanceId: node.instanceId,
    componentId: node.componentId,
    operations: env.operations,
    invoke: env.invoke,
    signal: env.signal,
    subscribeEvent,
    renderBlock: env.renderBlock,
    renderComponent: (child, sig) => renderNode(child, env, sig ?? env.signal, depth + 1, next),
    component: env.component,
    hasReactComponent: (id) => env.components.get(id)?.framework === "react",
    dataRenderer: (format, version) => resolveRendererComponent(env.components, env.component, format, version),
    ...(pickDefined(env, EXT_CTX_KEYS) as Partial<UiComponentContext>),
    ...(env.route ? { route: env.route } : {}),
    ...(env.pages ? { pages: env.pages } : {}),
    ...(env.reload ? { reload: env.reload } : {}),
    ...(env.setPageTitle ? { setPageTitle: env.setPageTitle } : {}),
    ...(resolved.data !== undefined ? { data: resolved.data } : {}),
    ...(node.props !== undefined ? { props: node.props } : {}),
    ...(resolved.children !== undefined ? { children: resolved.children } : {}),
  };
}

export function useBinding(node: UiComponentNode, env: Pick<ComposeEnv, "operations" | "invoke" | "signal">) {
  const { operations, invoke, signal } = env;
  const [bound, setBound] = useState<{ readonly ready: boolean; readonly data?: JsonValue; readonly error?: string }>(
    () => ({ ready: !node.binding }),
  );
  useEffect(() => {
    if (!node.binding) return;
    let active = true;
    void resolveBinding(node.binding, operations, invoke, signal).then((res) => {
      if (!active || signal.aborted) return;
      setBound({
        ready: true,
        ...(res.data !== undefined ? { data: res.data } : {}),
        ...(res.error ? { error: res.error } : {}),
      });
    });
    return () => {
      active = false;
    };
  }, [operations, invoke, signal, node.binding]);
  return bound;
}

export function useDeclarativeChildren(
  node: UiComponentNode,
  env: ComposeEnv,
  depth: number,
  active: ReadonlySet<string>,
  enabled: boolean,
) {
  const hasChildren = Boolean(node.children?.length);
  const [state, setState] = useState<{ readonly ready: boolean; readonly children?: readonly HTMLElement[] }>(() => ({
    ready: !enabled || !hasChildren,
  }));
  useEffect(() => {
    if (!enabled || !hasChildren) return;
    let mounted = true;
    void renderNodeChildren(node, env, env.signal, depth, active).then((children) => {
      if (mounted && !env.signal.aborted) setState({ ready: true, ...(children !== undefined ? { children } : {}) });
    });
    return () => {
      mounted = false;
    };
  }, [active, depth, enabled, env, hasChildren, node]);
  return state;
}

export function useDomNode(
  node: UiComponentNode,
  env: ComposeEnv,
  depth: number,
  active: ReadonlySet<string>,
  enabled: boolean,
) {
  const [domEl, setDomEl] = useState<HTMLElement | undefined>(undefined);
  useEffect(() => {
    if (!enabled) return;
    let mounted = true;
    void renderNode(node, env, env.signal, depth, active).then((el) => {
      if (mounted && !env.signal.aborted) setDomEl(el);
    });
    return () => {
      mounted = false;
    };
  }, [active, depth, enabled, env, node]);
  return domEl;
}
