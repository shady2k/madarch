import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { OperationDescriptor } from "@madarch/contract-operations";
import type { UiComponentContext, UiComponentNode } from "@madarch/contract-ui";
import type { loadSlots } from "./slots.ts";
import { resolveBinding } from "./binding.ts";
import { renderNode, renderNodeChildren, type ComposeEnv } from "./compose.ts";

export function buildRootContext(
  slots: ReturnType<typeof loadSlots>,
  rootComponentId: string,
  ops: { readonly operations: readonly OperationDescriptor[]; readonly signal: AbortSignal },
  invoke: UiComponentContext["invoke"],
  extra: {
    readonly route: readonly string[];
    readonly pages: NonNullable<UiComponentContext["pages"]>;
    readonly reload: () => void;
    readonly setPageTitle?: UiComponentContext["setPageTitle"];
    readonly scroll?: UiComponentContext["scroll"];
    readonly discoveryCurrent?: boolean;
  },
): UiComponentContext {
  return {
    instanceId: "root",
    componentId: rootComponentId,
    operations: ops.operations,
    invoke,
    signal: ops.signal,
    renderBlock: slots.renderBlock,
    renderComponent: (node, sig) => slots.renderComponent(node, ops.operations, invoke, sig ?? ops.signal, extra),
    component: slots.component,
    route: extra.route,
    pages: extra.pages,
    reload: extra.reload,
    ...(extra.setPageTitle ? { setPageTitle: extra.setPageTitle } : {}),
    ...(extra.scroll ? { scroll: extra.scroll } : {}),
    ...(extra.discoveryCurrent !== undefined ? { discoveryCurrent: extra.discoveryCurrent } : {}),
  };
}

export function buildNodeContext(
  node: UiComponentNode,
  env: ComposeEnv,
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
    signal: env.signal,
    renderBlock: env.renderBlock,
    renderComponent: (child, sig) => renderNode(child, env, sig ?? env.signal, depth + 1, next),
    component: env.component,
    hasReactComponent: (id) => env.components.get(id)?.framework === "react",
    ...extensionContext(env),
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
  const [bound, setBound] = useState<{ readonly ready: boolean; readonly data?: unknown; readonly error?: string }>(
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
      if (!mounted || env.signal.aborted) return;
      setState({ ready: true, ...(children !== undefined ? { children } : {}) });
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
): HTMLElement | undefined {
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

const extensionContext = (env: ComposeEnv) => ({
  ...(env.objectExtensions ? { objectExtensions: env.objectExtensions } : {}),
  ...(env.objectCardOptions ? { objectCardOptions: env.objectCardOptions } : {}),
  ...(env.invalidateDiscovery ? { invalidateDiscovery: env.invalidateDiscovery } : {}),
  ...(env.discoveryCurrent !== undefined ? { discoveryCurrent: env.discoveryCurrent } : {}),
  ...(env.scroll ? { scroll: env.scroll } : {}),
});

export function useShellScroll() {
  const target = useRef<UiComponentContext["scroll"]>(undefined);
  const onScrollContainer = useCallback((ctrl: UiComponentContext["scroll"]) => {
    target.current = ctrl;
  }, []);
  const scroll = useMemo<NonNullable<UiComponentContext["scroll"]>>(
    () => ({
      top: () => target.current?.top() ?? 0,
      to: (top: number) => {
        target.current?.to(top);
      },
    }),
    [],
  );
  return { scroll, onScrollContainer };
}
