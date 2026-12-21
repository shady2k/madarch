import { t } from "./messages.ts";
import { createContext, createElement, useContext, type ComponentType, type ReactElement } from "react";
import type {
  UiComponentContext,
  UiComponentRender,
  UiComponentType,
  UiFramework,
  UiReactComponent,
  UiReactComponentProps,
} from "@madarch/contract-ui";

export interface ComponentEntry {
  readonly render: UiComponentRender | UiReactComponent;
  readonly framework: UiFramework;
}

export const UiRuntimeContext = createContext<UiComponentContext | undefined>(undefined);

function UnavailableComponent({ componentId }: { readonly componentId: string }): ReactElement {
  return (
    <span role="alert" className="ui-component-error" data-component-id={componentId}>
      {t("component-unavailable")} {componentId}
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
    if (!parent) {
      return <UnavailableComponent componentId={componentId} />;
    }
    if (!entry || entry.framework !== "react") {
      return typeof rawProps.fallback === "function" ? (
        (rawProps.fallback as () => ReactElement)()
      ) : (
        <UnavailableComponent componentId={componentId} />
      );
    }
    const componentProps =
      "fallback" in rawProps
        ? Object.fromEntries(Object.entries(rawProps).filter(([key]) => key !== "fallback"))
        : rawProps;
    const childContext: UiComponentContext = {
      ...parent,
      componentId,
      instanceId: `${parent.instanceId}:${componentId}`,
      props: componentProps,
    };
    const Component = entry.render as ComponentType<UiReactComponentProps>;
    return (
      <UiRuntimeContext.Provider value={childContext}>
        {createElement(Component, { context: childContext, props: componentProps })}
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
