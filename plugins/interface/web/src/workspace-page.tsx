import { createElement, useEffect, useState, type ComponentType, type ReactElement } from "react";
import type { UiComponentContext, UiComponentNode, UiReactComponentProps } from "@madarch/contract-ui";
import { resolveBinding } from "./binding.ts";
import { renderNode, renderPage, type ComposeEnv, type PageEntry } from "./compose.ts";
import { DomElementBridge } from "./react-mount.tsx";
import { UiRuntimeContext } from "./react-registry.tsx";

function buildNodeContext(node: UiComponentNode, env: ComposeEnv, data?: unknown): UiComponentContext {
  return {
    instanceId: node.instanceId,
    componentId: node.componentId,
    operations: env.operations,
    invoke: env.invoke,
    signal: env.signal,
    renderBlock: env.renderBlock,
    renderComponent: (child, sig) => renderNode(child, env, sig ?? env.signal),
    component: env.component,
    ...(env.route ? { route: env.route } : {}),
    ...(env.reload ? { reload: env.reload } : {}),
    ...(data !== undefined ? { data } : {}),
    ...(node.props !== undefined ? { props: node.props } : {}),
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

function DeclarativeNode({ node, env }: { readonly node: UiComponentNode; readonly env: ComposeEnv }): ReactElement {
  const entry = env.components.get(node.componentId);
  const bound = useBinding(node, env);
  const [domEl, setDomEl] = useState<HTMLElement | undefined>(undefined);

  useEffect(() => {
    if (!bound.ready || bound.error || !entry || entry.framework === "react") return;
    let active = true;
    void renderNode(node, env, env.signal).then((el) => {
      if (active && !env.signal.aborted) setDomEl(el);
    });
    return () => {
      active = false;
    };
  }, [bound.error, bound.ready, entry, env, node]);

  if (!entry) return <p role="alert">Component unavailable: {node.componentId}</p>;
  if (!bound.ready) return <div data-component-id={node.componentId} data-instance-id={node.instanceId} />;
  if (bound.error) return <p role="alert">{bound.error}</p>;
  if (entry.framework !== "react") return domEl ? <DomElementBridge element={domEl} /> : <div />;

  const ctx = buildNodeContext(node, env, bound.data);
  const Component = entry.render as ComponentType<UiReactComponentProps>;
  return (
    <div data-component-id={node.componentId} data-instance-id={node.instanceId}>
      <UiRuntimeContext.Provider value={ctx}>
        {createElement(Component, { context: ctx, ...(node.props !== undefined ? { props: node.props } : {}) })}
      </UiRuntimeContext.Provider>
    </div>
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
