import type { Plugin, ServiceToken } from "@madarch/plugin-api";
import type { OperationDescriptor } from "@madarch/contract-operations";
import type { UiComponentNode, UiPageDefinition } from "./page.ts";

export {
  cn,
  createRequestId,
  invokeFormWrite,
  FACET_CLASSES,
  facetForGroup,
  hashHref,
  record,
  route,
  text,
  type UiFacet,
} from "./helpers.ts";
export { colorTheme, type UiColorTheme } from "./theme.ts";
export type {
  UiComponentNode,
  UiDataBinding,
  UiPageDefaultRule,
  UiPageDefinition,
  UiPageNavigation,
  UiPageRoute,
} from "./page.ts";
export type {
  UiAlertProps,
  UiAlertVariant,
  UiChoiceMenuOption,
  UiChoiceMenuProps,
  UiFieldLabelProps,
  UiFormProps,
  UiTabItem,
  UiTabsProps,
  UiTextareaProps,
} from "./form-components.ts";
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
  UiPageHeaderProps,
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

export interface RelationReference {
  readonly id: string;
  readonly collection?: string;
  readonly label?: string;
  readonly relation?: string;
}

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
  readonly pages?: readonly { readonly pageId: string; readonly href: string; readonly page: UiPageDefinition }[];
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
      readonly css?: string;
      readonly stylesheets?: Readonly<Record<string, string>>;
      readonly fonts?: Readonly<Record<string, Blob>>;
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
