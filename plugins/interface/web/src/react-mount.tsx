import { t } from "./messages.ts";
import {
  Component,
  createElement,
  useEffect,
  useRef,
  type ComponentType,
  type ReactElement,
  type ReactNode,
} from "react";
import { createRoot } from "react-dom/client";
import type {
  UiComponentContext,
  UiPageDefinition,
  UiReactComponent,
  UiReactComponentProps,
  UiReactPageComponent,
  UiReactPageProps,
} from "@madarch/contract-ui";
import { UiRuntimeContext } from "./react-registry.tsx";

export function mountReactComponent(render: UiReactComponent, context: UiComponentContext): HTMLElement {
  const host = document.createElement("div");
  if (context.signal.aborted) return host;
  const Component = render as ComponentType<UiReactComponentProps>;
  const root = createRoot(host);
  let unmounted = false;
  const unmount = () => {
    if (unmounted) return;
    unmounted = true;
    queueMicrotask(() => {
      root.unmount();
    });
  };
  context.signal.addEventListener("abort", unmount, { once: true });
  root.render(
    createElement(
      UiRuntimeContext.Provider,
      { value: context },
      createElement(Component, {
        context,
        ...(context.props !== undefined ? { props: context.props } : {}),
      }),
    ),
  );
  return host;
}

export function mountReactPage(
  render: UiReactPageComponent,
  page: UiPageDefinition,
  renderComponent: UiComponentContext["renderComponent"],
): HTMLElement {
  const host = document.createElement("div");
  const Component = render as ComponentType<UiReactPageProps>;
  const root = createRoot(host);
  root.render(createElement(Component, { page, renderComponent }));
  return host;
}

class WorkspaceErrorBoundary extends Component<{ readonly children: ReactNode }, { readonly error?: string }> {
  override state: { readonly error?: string } = {};

  static getDerivedStateFromError(error: unknown): { readonly error: string } {
    return { error: error instanceof Error ? error.message : "Workspace render failed" };
  }

  override render(): ReactNode {
    if (this.state.error !== undefined) {
      return (
        <div className="ui-unavailable" data-diagnostic={this.state.error}>
          <p role="alert">{t("interface-unavailable")}</p>
        </div>
      );
    }
    return this.props.children;
  }
}

export function mountWorkspaceRoot(host: Element, tree: ReactNode): void {
  const root = createRoot(host);
  root.render(createElement(WorkspaceErrorBoundary, null, tree));
}

export function DomElementBridge({ element }: { readonly element: HTMLElement }): ReactElement {
  const hostRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    host.replaceChildren(element);
    return () => {
      host.replaceChildren();
    };
  }, [element]);
  return <div ref={hostRef} />;
}
