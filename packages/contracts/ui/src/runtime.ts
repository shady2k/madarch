import type { ReactElement, ReactNode } from "react";
export type { ReactElement, ReactNode } from "react";
import type { OperationDescriptor } from "@madarch/contract-operations";
import type { UiActiveTab, UiTabState, UiTarget } from "./target.ts";
import type {
  UiComponentNode,
  UiNavigationSnapshot,
  UiNavPage,
  UiObjectCardContext,
  UiObjectExtension,
  UiPageDefinition,
} from "./page.ts";
import type { UiRoleSet } from "./roles.ts";

type Invoke = (operation: string, input: unknown, signal: AbortSignal) => Promise<unknown>;
export interface UiRenderOptions {
  readonly invoke?: Invoke;
  readonly signal?: AbortSignal;
  readonly onActivate?:
    | ((binding: {
        readonly type: "participant" | "message" | "node" | "group" | "edge" | "fragment";
        readonly id: string;
        readonly text?: string;
      }) => void)
    | undefined;
}
export type Renderer = (format: string, source: string, options?: UiRenderOptions) => HTMLElement;

export interface RelationReference {
  readonly id: string;
  readonly collection?: string;
  readonly label?: string;
  readonly relation?: string;
}

export type UiComponentType<P extends object = Readonly<Record<string, unknown>>> = (props: P) => ReactElement | null;

/** Runtime context supplied to each rendered UI component instance. */
export interface UiComponentContext {
  readonly instanceId: string;
  readonly componentId: string;
  readonly operations: readonly OperationDescriptor[];
  readonly invoke: Invoke;
  readonly signal: AbortSignal;
  readonly subscribeEvent?: (
    topic: string,
    version: string,
    listener: (payload: unknown) => void,
    onReady?: (source: "snapshot" | "stream") => void,
  ) => () => void;
  readonly renderBlock: Renderer;
  readonly renderComponent: (node: UiComponentNode, signal?: AbortSignal) => Promise<HTMLElement>;
  readonly component: <P extends object = Readonly<Record<string, unknown>>>(componentId: string) => UiComponentType<P>;
  readonly route?: readonly string[];
  readonly activeTarget?: UiTarget;
  readonly activeTab?: UiActiveTab;
  readonly tabState?: UiTabState;
  readonly setTabState?: (patch: Partial<UiTabState>) => void;
  readonly navigation?: UiNavigationSnapshot;
  readonly objectRouteAvailable?: boolean;
  readonly pages?: readonly UiNavPage[];
  readonly reload?: () => void;
  readonly setPageTitle?: (routeKey: string, title: string) => void;
  readonly clearPageTitle?: (routeKey: string) => void;
  readonly scroll?: { readonly top: () => number; readonly to: (top: number) => void };
  readonly objectCard?: UiObjectCardContext;
  readonly roles?: UiRoleSet;
  readonly objectExtensions?: readonly Readonly<{ extensionId: string; extension: UiObjectExtension }>[];
  readonly objectCardOptions?: UiPageDefinition["objectCard"];
  readonly hasReactComponent?: (id: string) => boolean;
  readonly dataRenderer?: <P extends object = Readonly<Record<string, unknown>>>(
    format: string,
    version: string,
  ) => UiComponentType<P> | undefined;
  readonly rendererFormats?: ReadonlySet<string>;
  readonly discoveryCurrent?: boolean;
  readonly invalidateDiscovery?: () => void;
  readonly renderObjectExtension?: (
    node: UiComponentNode,
    card: UiObjectCardContext,
    instanceId: string,
  ) => ReactElement | null;

  readonly data?: unknown;
  readonly props?: UiComponentNode["props"];
  readonly children?: readonly HTMLElement[];
}

export type UiFramework = "dom" | "react";

export interface UiReactComponentProps<P = Readonly<Record<string, unknown>>> {
  readonly context: UiComponentContext;
  readonly props?: P;
}

export type UiReactComponent<P = never> = (props: UiReactComponentProps<P>) => ReactNode;

export interface UiReactPageProps {
  readonly page: UiPageDefinition;
  readonly renderComponent: UiComponentContext["renderComponent"];
}

export type UiReactPageComponent = (props: UiReactPageProps) => ReactNode;
export type UiComponentRender = (context: UiComponentContext) => HTMLElement | Promise<HTMLElement>;

export interface UiSlots {
  readonly "object-extension": UiObjectExtension;
  readonly renderer: (format: string, source: string, renderBlock: Renderer, options?: UiRenderOptions) => HTMLElement;
  readonly component: UiComponentRender | UiReactComponent;
  readonly page:
    | ((
        page: UiPageDefinition,
        renderComponent: UiComponentContext["renderComponent"],
      ) => HTMLElement | Promise<HTMLElement>)
    | UiReactPageComponent;
  readonly theme: () => string;
}
