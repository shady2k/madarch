import { useEffect, useState } from "react";
import type { UiComponentContext, UiComponentNode } from "@madarch/contract-ui";
import { resolveBinding } from "./binding.ts";
import { renderNode, renderNodeChildren, type ComposeEnv } from "./compose.ts";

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
    ...(env.route ? { route: env.route } : {}),
    ...(env.reload ? { reload: env.reload } : {}),
    ...(resolved.data !== undefined ? { data: resolved.data } : {}),
    ...(node.props !== undefined ? { props: node.props } : {}),
    ...(resolved.children !== undefined ? { children: resolved.children } : {}),
  };
}

export function useBinding(node: UiComponentNode, env: ComposeEnv) {
  const [bound, setBound] = useState<{ readonly ready: boolean; readonly data?: unknown; readonly error?: string }>(
    () => ({ ready: !node.binding }),
  );
  useEffect(() => {
    if (!node.binding) return;
    let active = true;
    void resolveBinding(node.binding, env.operations, env.invoke, env.signal).then((res) => {
      if (!active || env.signal.aborted) return;
      setBound({
        ready: true,
        ...(res.data !== undefined ? { data: res.data } : {}),
        ...(res.error ? { error: res.error } : {}),
      });
    });
    return () => {
      active = false;
    };
  }, [env, node.binding]);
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
