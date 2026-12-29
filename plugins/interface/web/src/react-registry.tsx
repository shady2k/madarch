import { markScreenSlots, screenAttributes, screenComponent } from "./screen-inspection.tsx";
import { safeInspectionProps } from "./inspection-props.ts";
import { t } from "./messages.ts";
import {
  Component,
  lazy,
  Suspense,
  createContext,
  createElement,
  useCallback,
  useContext,
  useSyncExternalStore,
  type ReactElement,
  type ReactNode,
} from "react";
import type {
  UiComponentContext,
  UiComponentRender,
  UiComponentType,
  UiFramework,
  UiContribution,
  UiReactComponent,
  UiReactComponentProps,
} from "@madarch/contract-ui";

type ReactRenderFn = (a: UiReactComponentProps) => ReactNode;
type ComponentSlot = Extract<UiContribution, { slot: "component" }>;
export type ComponentEntry = {
  readonly render: UiComponentRender | UiReactComponent;
  readonly framework: UiFramework;
  readonly renders?: ComponentSlot["renders"];
};
export interface ComponentRegistry {
  readonly get: (componentId: string) => ComponentEntry | undefined;
  readonly set: (componentId: string, entry?: ComponentEntry) => void;
  readonly subscribe: (componentId: string, listener: () => void) => () => void;
  readonly version: (componentId: string) => number;
  readonly dataRenderer: (format: string, version: string) => string | undefined;
}

export const UiRuntimeContext = createContext<UiComponentContext | undefined>(undefined);
const noopSubscribe = () => () => {};

export function createComponentRegistry(components: Map<string, ComponentEntry>): ComponentRegistry {
  const listeners = new Map<string, Set<() => void>>();
  const versions = new Map<string, number>();
  const notify = (id: string) => {
    versions.set(id, (versions.get(id) ?? 0) + 1);
    for (const listener of listeners.get(id) ?? []) listener();
  };
  return {
    get: (id) => components.get(id),
    dataRenderer: (format, version) => resolveRenderer(components, format, version),
    set: (id, entry) => {
      if (entry) components.set(id, entry);
      else components.delete(id);
      notify(id);
    },
    subscribe: (id, listener) => {
      const set = listeners.get(id) ?? new Set();
      listeners.set(id, set);
      set.add(listener);
      return () => {
        set.delete(listener);
        if (set.size === 0) listeners.delete(id);
      };
    },
    version: (id) => versions.get(id) ?? 0,
  };
}

function UnavailableComponent({ componentId }: { readonly componentId: string }): ReactElement {
  return (
    <span role="alert" className="ui-component-error" data-component-id={componentId}>
      {t("component-unavailable")} {componentId}
    </span>
  );
}
const stripFallback = (raw: Record<string, unknown>): Record<string, unknown> =>
  "fallback" in raw ? Object.fromEntries(Object.entries(raw).filter(([k]) => k !== "fallback")) : raw;
const renderFallback = (id: string, fallback: unknown): ReactElement =>
  typeof fallback === "function" ? (fallback as () => ReactElement)() : <UnavailableComponent componentId={id} />;
type BProps = { readonly version: number; readonly id: string; readonly inner: () => ReactNode };
type BState = { readonly version: number; readonly failed: boolean };
class HotReloadBoundary extends Component<BProps, BState> {
  override state: BState = { version: this.props.version, failed: false };
  static getDerivedStateFromError(): Pick<BState, "failed"> {
    return { failed: true };
  }
  static getDerivedStateFromProps(props: BProps, state: BState): BState | null {
    return props.version === state.version ? null : { version: props.version, failed: false };
  }
  override render(): ReactNode {
    return this.state.failed ? <UnavailableComponent componentId={this.props.id} /> : this.props.inner();
  }
}

export function deferReactComponent(id: string, load: () => Promise<unknown>): ReactRenderFn {
  const unavailable = () => ({ default: () => <UnavailableComponent componentId={id} /> });
  const Deferred = lazy<ReactRenderFn>(() =>
    load().then(
      (render) => (typeof render === "function" ? { default: render as ReactRenderFn } : unavailable()),
      unavailable,
    ),
  );
  return (props) => (
    <Suspense fallback={null}>
      <Deferred {...props} />
    </Suspense>
  );
}

function inspectorEnabled(id: string, context: UiComponentContext): boolean {
  return (
    id.startsWith("ui.") &&
    id !== "ui.component-inspector" &&
    context.hasReactComponent?.("ui.component-inspector") === true
  );
}

function inspect(
  id: string,
  props: Record<string, unknown>,
  context: UiComponentContext,
  child: ReactElement,
  screen: boolean,
) {
  const inspector = inspectorEnabled(id, context);
  if (!inspector && !screen) return child;
  return (
    <span
      style={{ display: "contents" }}
      data-ui-inspect={inspector ? id : undefined}
      data-ui-inspect-props={inspector ? safeInspectionProps(props) : undefined}
      {...(screen ? screenAttributes(id, props) : {})}
    >
      {child}
    </span>
  );
}

function provideContext(context: UiComponentContext, content: ReactElement) {
  return <UiRuntimeContext.Provider value={context}>{content}</UiRuntimeContext.Provider>;
}

function useComponentEntry(
  componentId: string,
  components: ReadonlyMap<string, ComponentEntry>,
  registry?: ComponentRegistry,
) {
  const subscribe = useCallback(
    (l: () => void) => (registry ? registry.subscribe(componentId, l) : noopSubscribe()),
    [],
  );
  const getSnapshot = useCallback(() => (registry ? registry.get(componentId) : components.get(componentId)), []);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

function adapterContent(parent: UiComponentContext, id: string, version: number, inner: () => ReactElement) {
  return parent.instanceId === "root" && parent.componentId === id ? (
    inner()
  ) : (
    <HotReloadBoundary version={version} id={id} inner={inner} />
  );
}

function makeAdapter(
  componentId: string,
  components: ReadonlyMap<string, ComponentEntry>,
  registry?: ComponentRegistry,
): UiComponentType<object> {
  const Inner = (p: { readonly fn: ReactRenderFn; readonly args: UiReactComponentProps }): ReactElement =>
    p.fn(p.args) as ReactElement;
  const Adapter = (input: object): ReactElement => {
    const rawProps: Record<string, unknown> = { ...input };
    const parent = useContext(UiRuntimeContext);
    const entry = useComponentEntry(componentId, components, registry);
    if (!parent) return <UnavailableComponent componentId={componentId} />;
    if (!entry || entry.framework !== "react") return renderFallback(componentId, rawProps.fallback);
    const props = stripFallback(rawProps);
    const screenInspection = screenComponent(componentId);
    const renderedProps = screenInspection ? markScreenSlots(props) : props;
    const context: UiComponentContext = {
      ...parent,
      componentId,
      instanceId: `${parent.instanceId}:${componentId}`,
      props: renderedProps,
    };
    const fn = entry.render as ReactRenderFn;
    const inner = () => createElement(Inner, { fn, args: { context, props: renderedProps } });
    const content = adapterContent(parent, componentId, registry?.version(componentId) ?? 0, inner);
    return provideContext(context, inspect(componentId, props, parent, content, screenInspection));
  };
  Adapter.displayName = `UiPlugin(${componentId})`;
  return Adapter;
}

export function createComponentLookup(
  components: ReadonlyMap<string, ComponentEntry>,
  registry?: ComponentRegistry,
): UiComponentContext["component"] {
  const adapters = new Map<string, UiComponentType<object>>();
  return <P extends object = Readonly<Record<string, unknown>>>(componentId: string): UiComponentType<P> => {
    const adapter = adapters.get(componentId) ?? makeAdapter(componentId, components, registry);
    adapters.set(componentId, adapter);
    return adapter;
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

function resolveRenderer(components: ReadonlyMap<string, ComponentEntry>, format: string, version: string) {
  const m = [...components].filter(([, e]) => e.renders?.format === format && e.renders.version === version);
  return m.length === 1 ? m[0]?.[0] : undefined;
}
export function resolveRendererComponent<P extends object = Readonly<Record<string, unknown>>>(
  components: ReadonlyMap<string, ComponentEntry>,
  lookup: UiComponentContext["component"],
  format: string,
  version: string,
): UiComponentType<P> | undefined {
  const id = resolveRenderer(components, format, version);
  return id ? lookup<P>(id) : undefined;
}
