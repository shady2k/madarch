export { splitSentenceRanges, splitSentences, type SentenceRange } from "./sentences.ts";
export { loadCollectionCounts } from "./collection-counts.ts";
export { graphCountTopic, graphCountUpdates, graphCountVersion } from "./graph-events.ts";
export type { UiTableLayout, UiTableLayoutProps } from "./table-layout.ts";
export type { UiInspection, UiInspectorProps } from "./inspection.ts";
export type { DispatchField, OperationDispatch } from "@madarch/contract-operations";
export type {
  UiPluginDependency,
  UiPluginDirectoryItem,
  UiPluginDirectoryProps,
  UiPluginSwitchProps,
  UiPluginSwitchState,
} from "./plugin-directory.ts";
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
  UiRenderOptions,
} from "./runtime.ts";
import type { UiComponentNode, UiPageDefinition } from "./page.ts";
import type { UiModule, UiToken } from "./contribution.ts";
export { searchCommands } from "./search-commands.ts";
export { dismissToast, showToast, subscribeToToastDismiss, subscribeToToasts, type UiToast } from "./toast.ts";
export type { UiModule, UiToken, UiContribution } from "./contribution.ts";
import type { ExtensionDeclaration, Plugin } from "@madarch/plugin-api";

export {
  cn,
  readProvenance,
  provenanceProps,
  createRequestId,
  fillTarget,
  invokeFormWrite,
  FACET_CLASSES,
  facetForGroup,
  hashHref,
  jsonObject,
  record,
  route,
  text,
  type JsonObject,
  type UiFacet,
} from "./helpers.ts";
export { colorTheme, installColorTheme, type ColorTheme, type UiColorTheme } from "./theme.ts";
export { isNavPageVisible, navLinkProps, SIDEBAR_CLASSES } from "./nav.ts";
export type {
  UiCollectionBinding,
  UiComponentNode,
  UiDataBinding,
  UiPageDefaultRule,
  UiPageDefinition,
  UiObjectCardContext,
  UiObjectExtension,
  UiPageNavigation,
  UiNavigationView,
  UiNavigationSnapshot,
  UiPageRoute,
} from "./page.ts";
export type {
  UiCheckboxProps,
  UiChoiceCardProps,
  UiDateTimeFieldProps,
  UiDateTimeLabels,
  UiDateTimePanelProps,
  UiRadioGroupOption,
  UiRadioGroupProps,
  UiSegmentedBarPalette,
  UiSegmentedBarProps,
  UiSegmentedBarSegment,
  UiSegmentedChoiceOption,
  UiSegmentedChoiceProps,
  UiToggleProps,
} from "./form-primitives.ts";
export type {
  UiAlertProps,
  UiAlertVariant,
  UiChoiceMenuOption,
  UiChoiceMenuProps,
  UiFieldLabelProps,
  UiFormActionsProps,
  UiFormFieldProps,
  UiFormLayoutProps,
  UiFormProps,
  UiTabItem,
  UiTabsProps,
  UiTextareaProps,
} from "./form-components.ts";
export type {
  UiAriaBool,
  UiBreadcrumbItem,
  UiBreadcrumbProps,
  UiBadgeProps,
  UiBadgeVariant,
  UiActionBindingProps,
  UiButtonProps,
  UiCopyKeyProps,
  UiDefinitionListItem,
  UiDefinitionListProps,
  UiCriteriaItem,
  UiCriteriaListProps,
  UiTypeAuthoringSource,
  UiTypeAuthoringGuideProps,
  UiRelationRailItem,
  UiRelationRailGroup,
  UiRelationRailProps,
  UiReadingLayoutProps,
  UiFieldHeadingProps,
  UiRecordHeaderProps,
  UiRecordSummaryItem,
  UiRecordSummaryProps,
  UiRecordTrailProps,
  UiSkeletonProps,
  UiEventsProps,
  UiDiagramFrameProps,
  UiDiagramRelationGroup,
  UiDiagramRelationGroupTarget,
  UiDisclosureProps,
  UiReadingContentProps,
  UiButtonSize,
  UiButtonVariant,
  UiHtmlProps,
  UiIconProps,
  UiInputChangeEvent,
  UiInputProps,
  UiInputType,
  UiDialogProps,
  UiPageHeaderProps,
  UiRef,
  UiSheetProps,
  UiSheetSide,
} from "./components.ts";

export type {
  UiCollectionProjectionField,
  UiCollectionProjectionItem,
  UiCollectionProjectionProps,
  UiReadingHistoryItem,
  UiReadingPageProps,
  UiReadingRecord,
  UiReadingRouteItem,
  UiReadingRouteProps,
  UiReadingTocItem,
  UiReadingWorkspaceLabels,
  UiReadingWorkspacePage,
  UiReadingWorkspaceProps,
  UiReadingWorkspaceTab,
} from "./reading-components.ts";

export type { UiDropdownMenuItem, UiDropdownMenuProps, UiTooltipProps } from "./overlay-components.ts";
export type { UiConfirmationPanelProps, UiOfflineActionProps, UiPageLoadingProps } from "./feedback-components.ts";
export type {
  UiNavigationDepth,
  UiNavigationHeadingProps,
  UiNavigationProps,
  UiProjectNavigationGroup,
  UiProjectNavigationItem,
  UiProjectNavigationProps,
} from "./navigation-components.ts";
export type {
  UiCodeFrameLine,
  UiCodeFrameLineTone,
  UiCodeFrameProps,
  UiInlineContentProps,
  UiInlineMention,
  UiMetadataLineItem,
  UiMetadataLineProps,
  UiSpace,
  UiSpaceAround,
  UiStackProps,
  UiSyntaxTokenKind,
  UiSyntaxTokenProps,
  UiTechnicalTextProps,
  UiTextProps,
  UiTypographyProps,
  UiTypographyVariant,
} from "./text-components.ts";
export type {
  UiSearchProps,
  UiShellLabels,
  UiShellProps,
  UiSidebarProps,
  UiSpaceSwitcherProps,
} from "./shell-components.ts";

type PageOverrides = Readonly<Partial<Pick<UiPageDefinition, "id" | "route" | "nav">>>;

function overridePage(definition: UiPageDefinition, overrides: PageOverrides): UiPageDefinition {
  const { nav, route, ...page } = overrides;
  return {
    ...definition,
    ...page,
    ...(nav && { nav: { ...definition.nav, ...nav } }),
    ...(route && { route: { ...definition.route, ...route } }),
  };
}

export function uiExtensions(module: UiModule | readonly UiModule[]): readonly ExtensionDeclaration[] {
  const modules: readonly UiModule[] = Array.isArray(module) ? module : [module];
  return Object.freeze(
    modules.map((item): ExtensionDeclaration => {
      switch (item.slot) {
        case "component":
          return Object.freeze({ slot: item.slot, id: item.componentId });
        case "page":
          return Object.freeze({ slot: item.slot, id: item.pageId });
        case "theme":
          return Object.freeze({ slot: item.slot, id: item.themeId });
        case "object-extension":
          return Object.freeze({ slot: item.slot, id: item.extensionId });
        case "renderer":
          return Object.freeze({ slot: item.slot, formats: Object.freeze([...item.formats]) });
      }
    }),
  );
}

export function withUiNodeProps(
  item: UiModule,
  componentId: string,
  props: NonNullable<UiComponentNode["props"]>,
  page?: PageOverrides,
): UiModule {
  if (item.slot !== "page" || !item.page.nodes.some((node) => node.componentId === componentId)) return item;
  const nodes = item.page.nodes.map((node) =>
    node.componentId === componentId ? { ...node, props: { ...node.props, ...props } } : node,
  );
  const definition = { ...item.page, nodes };
  const updated = page ? overridePage(definition, page) : definition;
  return { ...item, pageId: page?.id ?? item.pageId, page: updated };
}

export function uiPlugin(
  token: UiToken,
  module: UiModule | readonly UiModule[],
  version = "0.1.0",
): Plugin & {
  withNodeProps(componentId: string, props: NonNullable<UiComponentNode["props"]>, page?: PageOverrides): Plugin;
} {
  const extensions = uiExtensions(module);
  const serviceToken: UiToken = { name: token.name, version: token.version };
  return {
    withNodeProps(componentId, props, page) {
      const modules: readonly UiModule[] = Array.isArray(module) ? module : [module];
      return uiPlugin(
        token,
        modules.map((item) => withUiNodeProps(item, componentId, props, page)),
        version,
      );
    },
    manifest: {
      version,
      id: token.name,
      requires: [],
      provides: [{ name: token.name, version: token.version, extensions }],
    },
    setup(context) {
      context.provide(serviceToken, module);
    },
  };
}

export {
  ownerPresentation,
  readPresentation,
  relationSources,
  resolveRelationLabel,
  schemaPresentation,
  type UiPresentation,
  type UiRelationDirection,
  type UiRelationSourceMap,
} from "./type-presentation.ts";

export {
  loadQueryHrefs,
  objectHrefForOperation,
  parseTarget,
  targetHref,
  targetKey,
  type UiActiveTab,
  type UiTabState,
  type UiTarget,
} from "./target.ts";
export type {
  JsonValue,
  LayoutNode,
  ObjectRef,
  RelationScope,
  QueryFilter,
  QuerySort,
  RowFieldMeta,
  RowsResult,
  ViewDensity,
  ViewDisplayMode,
  ViewSpec,
} from "@madarch/contract-object";
export { staticCollection } from "./collection-view.ts";
export {
  LIST_SERVER_FOLDERS,
  createServerFolderPickerController,
  parseServerFolderListing,
} from "./server-folder-picker.ts";
export type {
  ServerFolderPickerController,
  ServerFolderPickerState,
  UiServerFolderPickerItem,
  UiServerFolderPickerListing,
  UiServerFolderPickerProps,
} from "./server-folder-picker.ts";
export type {
  UiCollectionPageProps,
  UiEntityPageProps,
  UiEntityWorkspaceProps,
  UiSchemaViewProps,
  UiTemplateTitleStyle,
  UiTypeCatalogProps,
  UiTypeDefinitionProps,
} from "./page-templates.ts";
export type {
  UiCollectionActionItem,
  UiCollectionActionsProps,
  UiCollectionEntryProps,
  UiCollectionMessageKind,
  UiCollectionMessageProps,
  UiCollectionToolsProps,
  UiEntityRowProps,
  UiRecordPickerItem,
  UiRecordPickerPage,
  UiRecordPickerProps,
  UiRecordPickerView,
} from "./collection-primitives.ts";
export type {
  UiCollectionRowControls,
  UiCollectionViewProps,
  UiIntent,
  UiIntentKind,
  UiRowAction,
  UiRowToggle,
  UiViewDescriptionProps,
  UiViewInspectorProps,
  UiViewOptionsProps,
  UiViewSelectorProps,
  UiViewToolPanel,
  UiViewToolsProps,
} from "./collection-view.ts";
export {
  catalogTypeLocation,
  DEFAULT_COLLECTION_VIEW,
  navigationViewHref,
  navigationViewLabel,
  readNavigationViews,
} from "./navigation.ts";
export type {
  UiNavigationPinScope,
  UiNavigationStorage,
  UiWorkspaceNavigationPageOption,
  UiWorkspaceNavigationProps,
  UiWorkspaceNavigationStatus,
  UiWorkspaceNavigationViewOption,
} from "./workspace-navigation.ts";
export {
  NAVIGATION_PINS_EVENT,
  defaultWorkspaceNavigation,
  navigationPinsStorageKey,
  navigationViewKey,
  parseNavigationPins,
  readNavigationPins,
  resolveNavigationPages,
  resolveNavigationViews,
  toggledNavigationPins,
  writeNavigationPins,
} from "./workspace-navigation.ts";
export type { WorkspaceNavigation, WorkspaceNavigationView } from "@madarch/contract-workspace-state";
export { resolveObjectBinding, supportsCollectionAction } from "./object.ts";
export type { UiBodyItem, UiLayout, UiObjectBinding, UiObjectModel, UiObjectSchema, UiRelation } from "./object.ts";
export { selectLayout, validateLayout } from "./layout.ts";
export type { LayoutAvailable } from "./layout.ts";
export type { UiDependencyNode, UiDependencyViewProps } from "./dependency-view.ts";
export {
  installReaderRole,
  orderByRole,
  readerRole,
  resolveRole,
  roleExpands,
  roleSetFromState,
  roleSourceFromPages,
  type UiReaderRoleRuntime,
  type UiReaderRoleState,
  type UiRoleDefinition,
  type UiRoleSet,
  type UiRoleSource,
} from "./roles.ts";

export type {
  UiAutomationWorkspaceProps,
  UiAutomationWorkspaceTab,
  UiDetailInspectorItem,
  UiDetailInspectorProps,
  UiEventFeedProps,
  UiProgressBreakdownProps,
  UiProgressLink,
  UiProgressMetric,
  UiProgressSegment,
  UiProgressSegmentTone,
  UiProgressSummaryProps,
  UiProgressValue,
  UiRecordInspectorProps,
  UiStageItem,
  UiStageItemProps,
  UiStageListProps,
  UiWorkCollectionProps,
  UiWorkViewProps,
  UiWorkspaceSettingsProps,
  UiWorkspaceSettingsSection,
} from "./workspace-components.ts";

export type { TraceSpan, TraceTreeProps } from "./trace-tree.ts";

export { resolveCardReference, resolveGraphReference, resolveSourceReferences } from "./graph-references.ts";
export {
  UI_DIAGRAM_VIEWPORT_EVENT,
  UI_DIAGRAM_VIEWPORT_SELECTOR,
  type UiDiagramViewportCommand,
} from "./diagram-viewport.ts";
