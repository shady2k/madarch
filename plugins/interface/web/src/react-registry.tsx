import { createContext, createElement, useContext, type ComponentType, type ReactElement } from "react";
import type { UiComponentContext, UiComponentType, UiReactComponentProps } from "@madarch/contract-ui";
import type { ComponentEntry } from "./compose.ts";

export const UiRuntimeContext = createContext<UiComponentContext | undefined>(undefined);

function UnavailableComponent({ componentId }: { readonly componentId: string }): ReactElement {
  return (
    <span role="alert" className="ui-component-error" data-component-id={componentId}>
      Component unavailable: {componentId}
    </span>
  );
}

function makeAdapter(
  componentId: string,
  components: ReadonlyMap<string, ComponentEntry>,
): ComponentType<Record<string, unknown>> {
  const Adapter = (rawProps: Record<string, unknown>): ReactElement => {
    const parent = useContext(UiRuntimeContext);
    const entry = components.get(componentId);
    if (!parent || !entry || entry.framework !== "react") {
      return <UnavailableComponent componentId={componentId} />;
    }
    const childContext: UiComponentContext = {
      ...parent,
      componentId,
      instanceId: `${parent.instanceId}:${componentId}`,
      props: rawProps,
    };
    const Component = entry.render as ComponentType<UiReactComponentProps>;
    return (
      <UiRuntimeContext.Provider value={childContext}>
        {createElement(Component, { context: childContext, props: rawProps })}
      </UiRuntimeContext.Provider>
    );
  };
  Adapter.displayName = `UiPlugin(${componentId})`;
  return Adapter;
}

export function createComponentLookup(
  components: ReadonlyMap<string, ComponentEntry>,
): UiComponentContext["component"] {
  const adapters = new Map<string, ComponentType<Record<string, unknown>>>();
  return <P = Readonly<Record<string, unknown>>,>(componentId: string): UiComponentType<P> => {
    let adapter = adapters.get(componentId);
    if (!adapter) {
      adapter = makeAdapter(componentId, components);
      adapters.set(componentId, adapter);
    }
    return adapter as unknown as UiComponentType<P>;
  };
}
