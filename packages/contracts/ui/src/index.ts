export type {
  RelationReference,
  Renderer,
  UiComponentContext,
  UiComponentRender,
  UiComponentType,
  UiFramework,
  UiReactComponent,
  UiReactComponentProps,
  UiReactPageComponent,
  UiReactPageProps,
  UiSlots,
} from "./runtime.ts";
import type { UiModule, UiToken } from "./contribution.ts";
export type { UiModule, UiToken, UiContribution } from "./contribution.ts";
import type { Plugin } from "@madarch/plugin-api";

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
  UiObjectCardContext,
  UiObjectExtension,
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

export function uiPlugin(
  token: UiToken,
  module: UiModule | readonly UiModule[],
): Plugin & {
  withNodeProps(componentId: string, props: Readonly<Record<string, unknown>>): Plugin;
} {
  return {
    withNodeProps(componentId, props) {
      const modules: readonly UiModule[] = Array.isArray(module) ? module : [module];
      return uiPlugin(
        token,
        modules.map((item) => {
          if (item.slot !== "page") return item;
          const nodes = item.page.nodes.map((node) =>
            node.componentId === componentId ? { ...node, props: { ...node.props, ...props } } : node,
          );
          return { ...item, page: { ...item.page, nodes } };
        }),
      );
    },
    manifest: { id: token.name, requires: [], provides: [token] },
    setup(context) {
      context.provide(token, module);
    },
  };
}
