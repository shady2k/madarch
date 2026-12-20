import type { Plugin, ServiceToken } from "@madarch/plugin-api";
import type { OperationDescriptor } from "@madarch/contract-operations";

export { hashHref, record, route, text } from "./helpers.ts";
export type {
  UiAriaBool,
  UiBadgeProps,
  UiBadgeVariant,
  UiButtonProps,
  UiButtonSize,
  UiButtonVariant,
  UiHtmlProps,
  UiIconProps,
  UiInputChangeEvent,
  UiInputProps,
  UiInputType,
  UiRef,
  UiSearchProps,
  UiSheetProps,
  UiSheetSide,
  UiShellLabels,
  UiShellProps,
  UiSidebarProps,
  UiSpaceSwitcherProps,
} from "./components.ts";

type Invoke = (operation: string, input: unknown, signal: AbortSignal) => Promise<unknown>;
export type Renderer = (format: string, source: string) => HTMLElement;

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

/** Optional hash route pattern matched by a page declaration. */
export interface UiPageRoute {
  readonly prefix: string;
  readonly arity?: number;
}

/** Optional condition for selecting a page on the default empty route. */
export interface UiPageDefaultRule {
  readonly priority?: number;
  readonly when?: {
    readonly operation: string;
    readonly input?: unknown;
    readonly select?: string;
    readonly exists?: boolean;
  };
}

/** Declarative page assembled from an arbitrary list or tree of component instances. */
export interface UiPageDefinition {
  readonly id: string;
  readonly title?: string;
  readonly route?: UiPageRoute;
  readonly defaultRoute?: UiPageDefaultRule;
  readonly nodes: readonly UiComponentNode[];
}

/** Synchronous React component handle returned by context.component<P>(componentId). */
export type UiComponentType<P = Readonly<Record<string, unknown>>> = (
  props: P,
) => string | number | boolean | null | undefined;

/** Runtime context supplied to each rendered UI component instance. */
export interface UiComponentContext {
  readonly instanceId: string;
  readonly componentId: string;
  readonly operations: readonly OperationDescriptor[];
  readonly invoke: Invoke;
  readonly signal: AbortSignal;
  readonly renderBlock: Renderer;
  readonly renderComponent: (node: UiComponentNode, signal?: AbortSignal) => Promise<HTMLElement>;
  readonly component: <P = Readonly<Record<string, unknown>>>(componentId: string) => UiComponentType<P>;
  readonly route?: readonly string[];
  readonly reload?: () => void;
  readonly data?: unknown;
  readonly props?: Readonly<Record<string, unknown>>;
  readonly children?: readonly HTMLElement[];
}

export type UiFramework = "dom" | "react";

export interface UiReactComponentProps<P = Readonly<Record<string, unknown>>> {
  readonly context: UiComponentContext;
  readonly props?: P;
}

export type UiReactComponent<P = never> = (props: UiReactComponentProps<P>) => unknown;

export interface UiReactPageProps {
  readonly page: UiPageDefinition;
  readonly renderComponent: UiComponentContext["renderComponent"];
}

export type UiReactPageComponent = (props: UiReactPageProps) => unknown;
export type UiComponentRender = (context: UiComponentContext) => HTMLElement | Promise<HTMLElement>;

export interface UiSlots {
  readonly renderer: (format: string, source: string, renderBlock: Renderer) => HTMLElement;
  readonly component: UiComponentRender | UiReactComponent;
  readonly page:
    | ((
        page: UiPageDefinition,
        renderComponent: UiComponentContext["renderComponent"],
      ) => HTMLElement | Promise<HTMLElement>)
    | UiReactPageComponent;
  readonly theme: () => string;
}

type UiSlot = keyof UiSlots;

export type UiModule = { readonly version: string } & (
  | { readonly slot: "renderer"; readonly formats: readonly string[]; readonly entry: string }
  | {
      readonly slot: "component";
      readonly componentId: string;
      readonly entry: string;
      readonly framework?: UiFramework;
    }
  | {
      readonly slot: "page";
      readonly pageId: string;
      readonly page: UiPageDefinition;
      readonly entry?: string;
      readonly framework?: UiFramework;
    }
  | {
      readonly slot: "theme";
      readonly themeId: string;
      readonly cssEntry?: string;
      readonly css?: string;
      readonly assetsDir?: string;
      readonly entry?: string;
    }
);

export type UiToken = ServiceToken<UiModule | readonly UiModule[]>;

export interface UiContribution {
  readonly slot: UiSlot;
  readonly version: string;
  readonly url: string;
  readonly formats?: readonly string[];
  readonly componentId?: string;
  readonly pageId?: string;
  readonly page?: UiPageDefinition;
  readonly framework?: UiFramework;
  readonly themeId?: string;
}

export function uiPlugin(token: UiToken, module: UiModule | readonly UiModule[]): Plugin {
  return {
    manifest: { id: token.name, requires: [], provides: [token] },
    setup(context) {
      context.provide(token, module);
    },
  };
}
