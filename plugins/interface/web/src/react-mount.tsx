import { createElement, type ComponentType } from "react";
import { createRoot } from "react-dom/client";
import type {
  UiComponentContext,
  UiPageDefinition,
  UiReactComponent,
  UiReactComponentProps,
  UiReactPageComponent,
  UiReactPageProps,
  UiReactView,
} from "@madarch/contract-ui";
import { TooltipProvider } from "@madarch/ui-primitives";

export function mountReactComponent(render: UiReactComponent, context: UiComponentContext): HTMLElement {
  const host = document.createElement("div");
  const Component = render as ComponentType<UiReactComponentProps>;
  const root = createRoot(host);
  root.render(createElement(TooltipProvider, null, createElement(Component, { context })));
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

export function mountReactView<P extends object>(render: UiReactView<P>, props: P): HTMLElement {
  const host = document.createElement("div");
  const Component = render as ComponentType<P>;
  const root = createRoot(host);
  root.render(createElement(TooltipProvider, null, createElement(Component, props)));
  return host;
}
