import type { Plugin, ServiceToken } from "@madarch/plugin-api";
import type { CollectionPresentation, OperationDescriptor } from "@madarch/contract-operations";

export { hashHref, record, route, text } from "./helpers.ts";

type Invoke = (operation: string, input: unknown, signal: AbortSignal) => Promise<unknown>;
export type Renderer = (format: string, source: string) => HTMLElement;
export interface HomePage {
  readonly operations: readonly OperationDescriptor[];
  readonly invoke: Invoke;
  readonly signal: AbortSignal;
  readonly renderBlock: Renderer;
  readonly renderComponent?: UiComponentContext["renderComponent"];
}
export interface CollectionPage {
  readonly operation: string;
  readonly metadata: CollectionPresentation;
  readonly invoke: Invoke;
  readonly signal: AbortSignal;
  readonly renderComponent?: UiComponentContext["renderComponent"];
}
export interface ObjectPage extends CollectionPage {
  readonly id: string;
  readonly renderBlock: Renderer;
  readonly relations?: UiSlots["relations"];
}
export interface OnboardingPage {
  readonly invoke: Invoke;
  readonly signal: AbortSignal;
  readonly onReady: () => void;
  readonly renderComponent?: UiComponentContext["renderComponent"];
}
export interface RelationPanel {
  readonly outgoing: unknown;
  readonly incoming: unknown;
}
/** An authorized edge endpoint. collection is the target list operation name. */
export interface RelationReference {
  readonly id: string;
  readonly collection?: string;
  readonly label?: string;
  readonly relation?: string;
}
/** Data binding attached to a component instance inside a composed page. */
export interface UiDataBinding {
  readonly operation: string;
  readonly input?: unknown;
  readonly select?: string;
}
/** Declarative node in a page composition tree. Multiple nodes may share componentId with distinct instanceId. */
export interface UiComponentNode {
  readonly componentId: string;
  readonly instanceId: string;
  readonly props?: Readonly<Record<string, unknown>>;
  readonly binding?: UiDataBinding;
  readonly children?: readonly UiComponentNode[];
}
/** Declarative page assembled from an arbitrary list or tree of component instances. */
export interface UiPageDefinition {
  readonly id: string;
  readonly title?: string;
  readonly nodes: readonly UiComponentNode[];
}
/** Runtime context supplied to each rendered UI component instance. */
export interface UiComponentContext {
  readonly instanceId: string;
  readonly componentId: string;
  readonly operations: readonly OperationDescriptor[];
  readonly invoke: Invoke;
  readonly signal: AbortSignal;
  readonly renderBlock: Renderer;
  readonly renderComponent: (node: UiComponentNode, signal?: AbortSignal) => Promise<HTMLElement>;
  readonly data?: unknown;
  readonly props?: Readonly<Record<string, unknown>>;
  readonly children?: readonly HTMLElement[];
}
export type UiFramework = "dom" | "react";
export interface UiReactComponentProps {
  readonly context: UiComponentContext;
}
export type UiReactComponent = (props: UiReactComponentProps) => unknown;
export interface UiReactPageProps {
  readonly page: UiPageDefinition;
  readonly renderComponent: UiComponentContext["renderComponent"];
}
export type UiReactPageComponent = (props: UiReactPageProps) => unknown;
export type UiReactView<P> = (props: P) => unknown;
export type UiComponentRender = (context: UiComponentContext) => HTMLElement | Promise<HTMLElement>;
export interface UiSlots {
  readonly home: ((page: HomePage) => HTMLElement | Promise<HTMLElement>) | UiReactView<{ readonly page: HomePage }>;
  readonly navigation:
    | ((operations: readonly OperationDescriptor[]) => HTMLElement)
    | UiReactView<{ readonly operations: readonly OperationDescriptor[] }>;
  readonly tabs: UiSlots["navigation"];
  readonly collection:
    | ((page: CollectionPage) => Promise<HTMLElement>)
    | UiReactView<{ readonly page: CollectionPage }>;
  readonly object: ((page: ObjectPage) => Promise<HTMLElement>) | UiReactView<{ readonly page: ObjectPage }>;
  readonly relations: ((panel: RelationPanel) => HTMLElement) | UiReactView<{ readonly panel: RelationPanel }>;
  readonly onboarding:
    | ((page: OnboardingPage) => Promise<HTMLElement>)
    | UiReactView<{ readonly page: OnboardingPage }>;
  readonly "renderer.v1": (format: string, source: string, renderBlock: Renderer) => HTMLElement;
  readonly "component.v1": UiComponentRender | UiReactComponent;
  readonly "page.v1":
    | ((
        page: UiPageDefinition,
        renderComponent: UiComponentContext["renderComponent"],
      ) => HTMLElement | Promise<HTMLElement>)
    | UiReactPageComponent;
  readonly "theme.v1": () => string;
}
type LegacySlot = "home" | "navigation" | "tabs" | "collection" | "object" | "relations" | "onboarding";
type UiSlot = keyof UiSlots;
export type UiModule =
  | { [K in LegacySlot]: { readonly slot: K; readonly entry: string; readonly framework?: UiFramework } }[LegacySlot]
  | { readonly slot: "renderer.v1"; readonly entry: string; readonly formats: readonly string[] }
  | {
      readonly slot: "component.v1";
      readonly entry: string;
      readonly componentId: string;
      readonly framework?: UiFramework;
    }
  | {
      readonly slot: "page.v1";
      readonly pageId: string;
      readonly page: UiPageDefinition;
      readonly entry?: string;
      readonly framework?: UiFramework;
    }
  | {
      readonly slot: "theme.v1";
      readonly themeId: string;
      readonly cssEntry?: string;
      readonly css?: string;
      readonly entry?: string;
    };
export type UiToken = ServiceToken<UiModule>;
export interface UiContribution {
  readonly slot: UiSlot;
  readonly url: string;
  readonly formats?: readonly string[];
  readonly componentId?: string;
  readonly pageId?: string;
  readonly page?: UiPageDefinition;
  readonly framework?: UiFramework;
  readonly themeId?: string;
}

export function uiPlugin(token: UiToken, module: UiModule): Plugin {
  return {
    manifest: { id: token.name, requires: [], provides: [token.name] },
    setup(context) {
      context.provide(token, module);
    },
  };
}
