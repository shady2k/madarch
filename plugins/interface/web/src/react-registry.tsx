import { t } from "./messages.ts";
import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useSyncExternalStore,
  type ComponentType,
  type ReactElement,
} from "react";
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

export interface ComponentRegistry {
  readonly get: (componentId: string) => ComponentEntry | undefined;
  readonly set: (componentId: string, entry: ComponentEntry) => void;
  readonly subscribe: (componentId: string, listener: () => void) => () => void;
  readonly version: (componentId: string) => number;
}

export const UiRuntimeContext = createContext<UiComponentContext | undefined>(undefined);

const noopSubscribe = () => () => {};

export function createComponentRegistry(components: Map<string, ComponentEntry>): ComponentRegistry {
  const listeners = new Map<string, Set<() => void>>();
  const versions = new Map<string, number>();
  return {
    get: (componentId) => components.get(componentId),
    set: (componentId, entry) => {
      components.set(componentId, entry);
      versions.set(componentId, (versions.get(componentId) ?? 0) + 1);
      const set = listeners.get(componentId);
      if (set) for (const listener of set) listener();
    },
    subscribe: (componentId, listener) => {
      let set = listeners.get(componentId);
      if (!set) {
        set = new Set();
        listeners.set(componentId, set);
      }
      set.add(listener);
      return () => {
        set.delete(listener);
        if (set.size === 0) listeners.delete(componentId);
      };
    },
    version: (componentId) => versions.get(componentId) ?? 0,
  };
}

function UnavailableComponent({ componentId }: { readonly componentId: string }): ReactElement {
  return (
    <span role="alert" className="ui-component-error" data-component-id={componentId}>
      {t("component-unavailable")} {componentId}
    </span>
  );
}

function stripFallback(rawProps: Record<string, unknown>): Record<string, unknown> {
  if (!("fallback" in rawProps)) return rawProps;
  return Object.fromEntries(Object.entries(rawProps).filter(([key]) => key !== "fallback"));
}

function renderFallback(componentId: string, fallback: unknown): ReactElement {
  return typeof fallback === "function" ? (
    (fallback as () => ReactElement)()
  ) : (
    <UnavailableComponent componentId={componentId} />
  );
}

function makeAdapter(
  componentId: string,
  components: ReadonlyMap<string, ComponentEntry>,
  registry?: ComponentRegistry,
): ComponentType<Record<string, unknown>> {
  const Adapter = (rawProps: Record<string, unknown>): ReactElement => {
    const parent = useContext(UiRuntimeContext);
    const subscribe = useCallback(
      (listener: () => void) => (registry ? registry.subscribe(componentId, listener) : noopSubscribe()),
      [],
    );
    const getSnapshot = useCallback(() => (registry ? registry.get(componentId) : components.get(componentId)), []);
    const entry = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
    if (!parent) return <UnavailableComponent componentId={componentId} />;
    if (!entry || entry.framework !== "react") return renderFallback(componentId, rawProps.fallback);
    const componentProps = stripFallback(rawProps);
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
  registry?: ComponentRegistry,
): UiComponentContext["component"] {
  const adapters = new Map<string, ComponentType<Record<string, unknown>>>();
  return <P = Readonly<Record<string, unknown>>,>(componentId: string): UiComponentType<P> => {
    let adapter = adapters.get(componentId);
    if (!adapter) {
      adapter = makeAdapter(componentId, components, registry);
      adapters.set(componentId, adapter);
    }
    return adapter as unknown as UiComponentType<P>;
  };
}

export function createVersionBus() {
  let rev = 0;
  const listeners = new Set<() => void>();
  return {
    version: () => rev,
    bump: () => {
      rev += 1;
      for (const listener of listeners) listener();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export function addUniqueComponent(
  components: Map<string, ComponentEntry>,
  componentId: string | undefined,
  render: UiComponentRender | UiReactComponent,
  framework?: UiFramework,
): void {
  if (!componentId) return;
  if (components.has(componentId)) throw new Error(`Duplicate UI componentId: ${componentId}`);
  components.set(componentId, { render, framework: framework ?? "dom" });
}

export function applyComponentSlot(
  registry: ComponentRegistry,
  componentId: string | undefined,
  render: unknown,
  framework?: UiFramework,
): void {
  if (componentId && typeof render === "function") {
    registry.set(componentId, {
      render: render as UiComponentRender | UiReactComponent,
      framework: framework ?? "dom",
    });
  }
}
