import { markScreenSlots, screenAttributes, screenComponent } from "./screen-inspection.tsx";
import { t } from "./messages.ts";
import { createElement, useEffect, useState, type ComponentType, type ReactElement } from "react";
import type { JsonValue, UiComponentNode, UiReactComponentProps } from "@madarch/contract-ui";
import { MAX_COMPOSE_DEPTH, renderPage, type ComposeEnv, type PageEntry } from "./compose.ts";
import { DomElementBridge } from "./react-mount.tsx";
import { ObjectExtensionNode } from "./object-extension-node.tsx";
import { UiRuntimeContext } from "./react-registry.tsx";
import { buildNodeContext, useBinding, useDeclarativeChildren, useDomNode } from "./workspace-node-hooks.ts";

const EMPTY_ACTIVE: ReadonlySet<string> = new Set();

function renderNodeError(node: UiComponentNode, message: string): ReactElement {
  return (
    <div className="ui-component-error" data-component-id={node.componentId} data-instance-id={node.instanceId}>
      <p role="alert">{message}</p>
    </div>
  );
}

interface NodeViewProps {
  readonly node: UiComponentNode;
  readonly env: ComposeEnv;
  readonly depth: number;
  readonly active: ReadonlySet<string>;
}

function screenNodeProps(node: UiComponentNode) {
  if (!screenComponent(node.componentId)) return { props: node.props, attrs: {} };
  const props = node.props ?? {};
  return { props: markScreenSlots(props), attrs: screenAttributes(node.componentId, props) };
}

function ReactNodeView({
  node,
  env,
  depth,
  active,
  render,
  data,
}: NodeViewProps & { readonly render: ComponentType<UiReactComponentProps>; readonly data?: JsonValue }): ReactElement {
  const childState = useDeclarativeChildren(node, env, depth, active, true);
  if (!childState.ready) {
    return <div data-component-id={node.componentId} data-instance-id={node.instanceId} />;
  }
  const base = buildNodeContext(node, env, depth, active, {
    ...(data !== undefined ? { data } : {}),
    ...(childState.children !== undefined ? { children: childState.children } : {}),
  });
  const { props, attrs } = screenNodeProps(node);
  const ctx: typeof base = {
    ...base,
    ...(props ? { props } : {}),
    renderObjectExtension: (child, card, id) => (
      <ObjectExtensionNode key={id} node={child} context={base} card={card} id={id} />
    ),
  };
  return (
    <div data-component-id={node.componentId} data-instance-id={node.instanceId} {...attrs}>
      <UiRuntimeContext.Provider value={ctx}>
        {createElement(render, { context: ctx, ...(props !== undefined ? { props } : {}) })}
      </UiRuntimeContext.Provider>
    </div>
  );
}

function DomNodeView({ node, env, depth, active }: NodeViewProps): ReactElement {
  const domEl = useDomNode(node, env, depth, active, true);
  return domEl ? <DomElementBridge element={domEl} /> : <div />;
}

function BoundNodeView({
  node,
  env,
  depth,
  active,
  bound,
}: NodeViewProps & {
  readonly bound: { readonly ready: boolean; readonly data?: JsonValue; readonly error?: string };
}) {
  const entry = env.components.get(node.componentId);
  if (!entry)
    return (
      <p role="alert">
        {t("component-unavailable")} {node.componentId}
      </p>
    );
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
  const bound = useBinding(node, env);
  if (depth > MAX_COMPOSE_DEPTH || active.has(node.instanceId)) {
    return renderNodeError(node, t("nesting-limit"));
  }
  return <BoundNodeView node={node} env={env} depth={depth} active={active} bound={bound} />;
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
  const nodeEnv = entry.page.objectCard ? { ...env, objectCardOptions: entry.page.objectCard } : env;
  return (
    <div className="ui-page" data-page-id={entry.page.id}>
      {entry.page.nodes.map((node) => (
        <DeclarativeNode key={node.instanceId} node={node} env={nodeEnv} />
      ))}
    </div>
  );
}
