import { createElement, useEffect, useRef, type ComponentType, type ReactElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type {
  UiComponentContext,
  UiPageDefinition,
  UiReactComponent,
  UiReactComponentProps,
  UiReactPageComponent,
  UiReactPageProps,
} from "@madarch/contract-ui";
import { TooltipProvider } from "@madarch/ui-primitives";
import { UiRuntimeContext } from "./react-registry.tsx";

export function mountReactComponent(render: UiReactComponent, context: UiComponentContext): HTMLElement {
  const host = document.createElement("div");
  const Component = render as ComponentType<UiReactComponentProps>;
  const root = createRoot(host);
  root.render(
    createElement(
      TooltipProvider,
      null,
      createElement(
        UiRuntimeContext.Provider,
        { value: context },
        createElement(Component, {
          context,
          ...(context.props !== undefined ? { props: context.props } : {}),
        }),
      ),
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
  root.render(createElement(TooltipProvider, null, createElement(Component, { page, renderComponent })));
  return host;
}

export function mountWorkspaceRoot(host: Element, tree: ReactNode): void {
  const root = createRoot(host);
  root.render(createElement(TooltipProvider, null, tree));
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
