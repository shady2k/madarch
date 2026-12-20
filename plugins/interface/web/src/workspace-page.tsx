import { createElement, useEffect, useState, type ComponentType, type ReactElement } from "react";
import type { UiComponentContext, UiComponentNode, UiReactComponentProps } from "@madarch/contract-ui";
import { resolveBinding } from "./binding.ts";
import {
  MAX_COMPOSE_DEPTH,
  renderNode,
  renderNodeChildren,
  renderPage,
  type ComposeEnv,
  type PageEntry,
} from "./compose.ts";
import { DomElementBridge } from "./react-mount.tsx";
import { UiRuntimeContext } from "./react-registry.tsx";

const EMPTY_ACTIVE: ReadonlySet<string> = new Set();

function buildNodeContext(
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

function useBinding(node: UiComponentNode, env: ComposeEnv) {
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

function useDeclarativeChildren(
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

function renderNodeError(node: UiComponentNode, message: string): ReactElement {
  return (
    <div className="ui-component-error" data-component-id={node.componentId} data-instance-id={node.instanceId}>
      <p role="alert">{message}</p>
    </div>
  );
}

function useDomNode(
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

interface NodeViewProps {
  readonly node: UiComponentNode;
  readonly env: ComposeEnv;
  readonly depth: number;
  readonly active: ReadonlySet<string>;
}

function ReactNodeView({
  node,
  env,
  depth,
  active,
  render,
  data,
}: NodeViewProps & { readonly render: ComponentType<UiReactComponentProps>; readonly data?: unknown }): ReactElement {
  const childState = useDeclarativeChildren(node, env, depth, active, true);
  if (!childState.ready) {
    return <div data-component-id={node.componentId} data-instance-id={node.instanceId} />;
  }
  const ctx = buildNodeContext(node, env, depth, active, {
    ...(data !== undefined ? { data } : {}),
    ...(childState.children !== undefined ? { children: childState.children } : {}),
  });
  return (
    <div data-component-id={node.componentId} data-instance-id={node.instanceId}>
      <UiRuntimeContext.Provider value={ctx}>
        {createElement(render, { context: ctx, ...(node.props !== undefined ? { props: node.props } : {}) })}
      </UiRuntimeContext.Provider>
    </div>
  );
}

function DomNodeView({ node, env, depth, active }: NodeViewProps): ReactElement {
  const domEl = useDomNode(node, env, depth, active, true);
  return domEl ? <DomElementBridge element={domEl} /> : <div />;
}

function DeclarativeNode({
  node,
  env,
  depth = 0,
  active = EMPTY_ACTIVE,
}: {
  readonly node: UiComponentNode;
  readonly env: ComposeEnv;
  readonly depth?: number;
  readonly active?: ReadonlySet<string>;
}): ReactElement {
  const limitExceeded = depth > MAX_COMPOSE_DEPTH || active.has(node.instanceId);
  const entry = env.components.get(node.componentId);
  const bound = useBinding(node, env);

  if (limitExceeded) return renderNodeError(node, "Component nesting limit reached.");
  if (!entry) return <p role="alert">Component unavailable: {node.componentId}</p>;
  if (!bound.ready) return <div data-component-id={node.componentId} data-instance-id={node.instanceId} />;
  if (bound.error) return <p role="alert">{bound.error}</p>;
  if (entry.framework !== "react") return <DomNodeView node={node} env={env} depth={depth} active={active} />;
  return (
    <ReactNodeView
      node={node}
      env={env}
      depth={depth}
      active={active}
      render={entry.render as ComponentType<UiReactComponentProps>}
      {...(bound.data !== undefined ? { data: bound.data } : {})}
    />
  );
}

export function ActivePageView({ entry, env }: { readonly entry: PageEntry; readonly env: ComposeEnv }): ReactElement {
  const [domPage, setDomPage] = useState<HTMLElement | undefined>(undefined);
  const isCustom = entry.render !== undefined;
  useEffect(() => {
    if (!isCustom) return;
    let active = true;
    void renderPage(entry, env).then((el) => {
      if (active && !env.signal.aborted) setDomPage(el);
    });
    return () => {
      active = false;
    };
  }, [entry, env, isCustom]);
  if (isCustom) return domPage ? <DomElementBridge element={domPage} /> : <div />;
  return (
    <div className="ui-page" data-page-id={entry.page.id}>
      {entry.page.nodes.map((node) => (
        <DeclarativeNode key={node.instanceId} node={node} env={env} />
      ))}
    </div>
  );
}
