import { createTraceTree, traceTreeUi } from "@madarch/plugin-ui-trace-tree";
import { operations } from "@madarch/contract-operations";
import { presetViews } from "./entities.ts";
import { withUiNodeProps, type UiModule } from "@madarch/contract-ui";
import { createAutomationsView, automationsUi } from "@madarch/plugin-page-automations";
import { createEvidencePanel, evidencePanelUi } from "@madarch/plugin-ui-evidence-panel";
import { createStatementLink, statementLinkUi } from "@madarch/plugin-ui-statement-link";
import { createSequenceView, sequenceViewUi } from "@madarch/plugin-ui-sequence-view";
import { createCatalog, catalogUi } from "@madarch/plugin-page-catalog";
import { createSettings, settingsUi } from "@madarch/plugin-page-settings";
import { createMilestoneUi, milestoneUi } from "@madarch/plugin-milestone";
import { createFileUi, fileUi } from "@madarch/plugin-file";
import { createPersonUi, personUi } from "@madarch/plugin-person";
import { createTaskUi, taskUi } from "@madarch/plugin-task";
import { createSources, sourcesUi } from "@madarch/plugin-page-sources";
import { createLogs, logsUi } from "@madarch/plugin-page-logs";
import { createDiagramFrame, diagramFrameUi } from "@madarch/plugin-ui-diagram-frame";
import { createDefinitionList, definitionListUi } from "@madarch/plugin-ui-definition-list";
import { createDialog, dialogUi } from "@madarch/plugin-ui-dialog";
import { createDisclosure, disclosureUi } from "@madarch/plugin-ui-disclosure";
import { createViewSelector, viewSelectorUi } from "@madarch/plugin-ui-view-selector";
import { createViewTools, viewToolsUi } from "@madarch/plugin-ui-view-tools";
import { createComponentInspector, componentInspectorUi } from "@madarch/plugin-ui-component-inspector";
import { createViewInspector, viewInspectorUi } from "@madarch/plugin-ui-view-inspector";
import { createViewOptions, viewOptionsUi } from "@madarch/plugin-ui-view-options";
import { createViewDescription, viewDescriptionUi } from "@madarch/plugin-ui-view-description";
import { createCollectionView, collectionViewUi } from "@madarch/plugin-ui-collection-view";
import { createCollectionTools, collectionToolsUi } from "@madarch/plugin-ui-collection-tools";
import { createEntityRow, entityRowUi } from "@madarch/plugin-ui-entity-row";
import { createCollectionEntry, collectionEntryUi } from "@madarch/plugin-ui-collection-entry";
import { createCollectionActions, collectionActionsUi } from "@madarch/plugin-ui-collection-actions";
import { createCollectionMessage, collectionMessageUi } from "@madarch/plugin-ui-collection-message";
import { createRecordPicker, recordPickerUi } from "@madarch/plugin-ui-record-picker";
import { createCollectionPage, collectionPageUi } from "@madarch/plugin-ui-collection-page";
import { createEntityPage, entityPageUi } from "@madarch/plugin-ui-entity-page";
import { createEntityWorkspace, entityWorkspaceUi } from "@madarch/plugin-ui-entity-workspace";
import { createTypeDefinition, typeDefinitionUi } from "@madarch/plugin-ui-type-definition";
import { createSchemaView, schemaViewUi } from "@madarch/plugin-ui-schema-view";
import { createReadingLayout, readingLayoutUi } from "@madarch/plugin-ui-reading-layout";
import { createRelationRail, relationRailUi } from "@madarch/plugin-ui-relation-rail";
import { createTypeAuthoringGuide, typeAuthoringGuideUi } from "@madarch/plugin-ui-type-authoring-guide";
import { createTypeCatalog, typeCatalogUi } from "@madarch/plugin-ui-type-catalog";
import { createDependencyView, dependencyViewUi } from "@madarch/plugin-ui-dependency-view";
import { createServerFolderPicker, serverFolderPickerUi } from "@madarch/plugin-ui-server-folder-picker";
import { createLanguageSwitcher, languageSwitcherUi } from "@madarch/plugin-language-switcher";
import { createReaderRoleSwitcher, readerRoleSwitcherUi } from "@madarch/plugin-ui-reader-role-switcher";
import { createSidebar, sidebarUi } from "@madarch/plugin-sidebar";
import { createHome, homeUi } from "@madarch/plugin-page-home";
import { createSpaceSwitcher, spaceSwitcherUi } from "@madarch/plugin-space-switcher";
import { createSearch, searchUi } from "@madarch/plugin-search";
import { createTabs, tabsUi } from "@madarch/plugin-tabs";
import { createProvenanceBadge, provenanceBadgeUi } from "@madarch/plugin-provenance-badge";
import { createThemeDefault, themeDefaultUi } from "@madarch/plugin-theme-default";
import { createButton, buttonUi } from "@madarch/plugin-ui-button";
import { createBadge, badgeUi } from "@madarch/plugin-ui-badge";
import { createInput, inputUi } from "@madarch/plugin-ui-input";
import { createTextarea, textareaUi } from "@madarch/plugin-ui-textarea";
import { createStack, stackUi } from "@madarch/plugin-ui-stack";
import { createText, textUi } from "@madarch/plugin-ui-text";
import { createTypography, typographyUi } from "@madarch/plugin-ui-typography";
import { createInlineContent, inlineContentUi } from "@madarch/plugin-ui-inline-content";
import { createMetadataLine, metadataLineUi } from "@madarch/plugin-ui-metadata-line";
import { createSyntaxToken, syntaxTokenUi } from "@madarch/plugin-ui-syntax-token";
import { createTechnicalText, technicalTextUi } from "@madarch/plugin-ui-technical-text";
import { createCodeFrame, codeFrameUi } from "@madarch/plugin-ui-code-frame";
import { createForm, formUi } from "@madarch/plugin-ui-form";
import { createPluginDirectory, pluginDirectoryUi } from "@madarch/plugin-ui-plugin-directory";
import { createPluginSwitch, pluginSwitchUi } from "@madarch/plugin-ui-plugin-switch";
import { createWorkspaceNavigation, workspaceNavigationUi } from "@madarch/plugin-ui-workspace-navigation";
import { createChoiceMenu, choiceMenuUi } from "@madarch/plugin-ui-choice-menu";
import { createCheckbox, checkboxUi } from "@madarch/plugin-ui-checkbox";
import { createChoiceCard, choiceCardUi } from "@madarch/plugin-ui-choice-card";
import { createDateTimeField, dateTimeFieldUi } from "@madarch/plugin-ui-date-time-field";
import { createDateTimePanel, dateTimePanelUi } from "@madarch/plugin-ui-date-time-panel";
import { createRadioGroup, radioGroupUi } from "@madarch/plugin-ui-radio-group";
import { createSegmentedBar, segmentedBarUi } from "@madarch/plugin-ui-segmented-bar";
import { createSegmentedChoice, segmentedChoiceUi } from "@madarch/plugin-ui-segmented-choice";
import { createToggle, toggleUi } from "@madarch/plugin-ui-toggle";
import { createCopyKey, copyKeyUi } from "@madarch/plugin-ui-copy-key";
import { createActionBinding, actionBindingUi } from "@madarch/plugin-ui-action-binding";
import { createCriteriaList, criteriaListUi } from "@madarch/plugin-ui-criteria-list";
import { createFieldHeading, fieldHeadingUi } from "@madarch/plugin-ui-field-heading";
import { createRecordHeader, recordHeaderUi } from "@madarch/plugin-ui-record-header";
import { createRecordSummary, recordSummaryUi } from "@madarch/plugin-ui-record-summary";
import { createRecordTrail, recordTrailUi } from "@madarch/plugin-ui-record-trail";
import { createProgressSummary, progressSummaryUi } from "@madarch/plugin-ui-progress-summary";
import { createProgressBreakdown, progressBreakdownUi } from "@madarch/plugin-ui-progress-breakdown";
import { createStageItem, stageItemUi } from "@madarch/plugin-ui-stage-item";
import { createStageList, stageListUi } from "@madarch/plugin-ui-stage-list";
import { createWorkView, workViewUi } from "@madarch/plugin-ui-work-view";
import { createWorkCollection, workCollectionUi } from "@madarch/plugin-ui-work-collection";
import { createEventFeed, eventFeedUi } from "@madarch/plugin-ui-event-feed";
import { createRecordInspector, recordInspectorUi } from "@madarch/plugin-ui-record-inspector";
import { createDetailInspector, detailInspectorUi } from "@madarch/plugin-ui-detail-inspector";
import { createWorkspaceSettings, workspaceSettingsUi } from "@madarch/plugin-ui-workspace-settings";
import { createAutomationWorkspace, automationWorkspaceUi } from "@madarch/plugin-ui-automation-workspace";
import { createDropdownMenu, dropdownMenuUi } from "@madarch/plugin-ui-dropdown-menu";
import { createTooltip, tooltipUi } from "@madarch/plugin-ui-tooltip";
import { createNavigation, navigationUi } from "@madarch/plugin-ui-navigation";
import { createToast, toastUi } from "@madarch/plugin-ui-toast";
import { createAlert, alertUi } from "@madarch/plugin-ui-alert";
import { createConfirmationPanel, confirmationPanelUi } from "@madarch/plugin-ui-confirmation-panel";
import { createPageLoading, pageLoadingUi } from "@madarch/plugin-ui-page-loading";
import { createOfflineAction, offlineActionUi } from "@madarch/plugin-ui-offline-action";
import { createPageHeader, pageHeaderUi } from "@madarch/plugin-ui-page-header";
import { createIcon, iconUi } from "@madarch/plugin-ui-icon";
import { createSheet, sheetUi } from "@madarch/plugin-ui-sheet";
import { createShell, shellUi } from "@madarch/plugin-ui-shell";
import { createTable, tableUi } from "@madarch/plugin-ui-table";
import { createCard, cardUi } from "@madarch/plugin-ui-card";
import { createFilterBar, filterBarUi } from "@madarch/plugin-ui-filter-bar";
import { createMasterDetail, masterDetailUi } from "@madarch/plugin-ui-master-detail";
import { createCharts, chartsUi } from "@madarch/plugin-ui-charts";
import { createChartsRenderer, chartsRendererUi } from "@madarch/plugin-renderer-charts";
import { createReadingContent, readingContentUi } from "@madarch/plugin-ui-reading-content";
import { createReadingRoute, readingRouteUi } from "@madarch/plugin-ui-reading-route";
import { createReadingPage, readingPageUi } from "@madarch/plugin-ui-reading-page";
import { createReadingWorkspace, readingWorkspaceUi } from "@madarch/plugin-ui-reading-workspace";
import { createCollectionProjection, collectionProjectionUi } from "@madarch/plugin-ui-collection-projection";
import { createBreadcrumb, breadcrumbUi } from "@madarch/plugin-ui-breadcrumb";
import { createFileCard, fileCardUi } from "@madarch/plugin-ui-file-card";
import { createLogViewer, logViewerUi } from "@madarch/plugin-ui-log-viewer";
import { createPageObject, pageObjectUi } from "@madarch/plugin-page-object";
import { createRelations, relationsUi } from "@madarch/plugin-ui-relations";
import { createOnboarding, onboardingUi } from "@madarch/plugin-page-onboarding";
import { createMarkdown, markdownUi } from "@madarch/plugin-markdown";
import { createMermaidUi, mermaidUi } from "@madarch/plugin-mermaid";
import { createLikeC4Ui, likec4Ui } from "@madarch/plugin-likec4";
import { createArchifyUi, archifyUi } from "@madarch/plugin-archify";

import type { Plugin } from "@madarch/plugin-api";
type Slot = (typeof UI_SLOTS)[number];

function webGrants(plugins: readonly Plugin[], slots: readonly Slot[]) {
  const manifests = new Map(plugins.map(({ manifest }) => [manifest.id, manifest]));
  return {
    ...Object.fromEntries(
      slots.map((slot) => {
        const manifest = manifests.get(slot.name);
        return [
          slot.name,
          {
            read: [...(manifest?.requires ?? []), ...(manifest?.optional ?? [])],
            provide: manifest?.provides ?? [slot],
          },
        ];
      }),
    ),
    web: { read: [operations, ...slots], provide: [] },
  };
}

const MILESTONE_WORK_CONFIG = {
  taskOperation: "task.list",
  stageOperation: "stage.list",
  taskEntityType: "task",
  parentRelation: "partOf",
  statusField: "status",
  titleFields: ["name", "title"],
  orderField: "order",
  criteriaField: "criteria",
  criterionField: "criterion",
  dueDateField: "target_date",
} as const;

const UI_ENTRIES = [
  [sidebarUi, createSidebar],
  [homeUi, createHome],
  [catalogUi, createCatalog],
  [settingsUi, createSettings],
  [milestoneUi, () => createMilestoneUi(MILESTONE_WORK_CONFIG)],
  [taskUi, createTaskUi],
  [fileUi, createFileUi],
  [personUi, createPersonUi],
  [spaceSwitcherUi, createSpaceSwitcher],
  [searchUi, createSearch],
  [tabsUi, createTabs],
  [provenanceBadgeUi, createProvenanceBadge],
  [themeDefaultUi, createThemeDefault],
  [buttonUi, createButton],
  [badgeUi, createBadge],
  [inputUi, createInput],
  [textareaUi, createTextarea],
  [stackUi, createStack],
  [textUi, createText],
  [typographyUi, createTypography],
  [inlineContentUi, createInlineContent],
  [metadataLineUi, createMetadataLine],
  [syntaxTokenUi, createSyntaxToken],
  [technicalTextUi, createTechnicalText],
  [codeFrameUi, createCodeFrame],
  [traceTreeUi, createTraceTree],
  [formUi, createForm],
  [choiceMenuUi, createChoiceMenu],
  [copyKeyUi, createCopyKey],
  [actionBindingUi, createActionBinding],
  [criteriaListUi, createCriteriaList],
  [fieldHeadingUi, createFieldHeading],
  [recordHeaderUi, createRecordHeader],
  [recordSummaryUi, createRecordSummary],
  [recordTrailUi, createRecordTrail],
  [progressSummaryUi, createProgressSummary],
  [progressBreakdownUi, createProgressBreakdown],
  [stageItemUi, createStageItem],
  [stageListUi, createStageList],
  [workViewUi, createWorkView],
  [workCollectionUi, createWorkCollection],
  [eventFeedUi, createEventFeed],
  [recordInspectorUi, createRecordInspector],
  [detailInspectorUi, createDetailInspector],
  [workspaceSettingsUi, createWorkspaceSettings],
  [automationWorkspaceUi, createAutomationWorkspace],
  [dropdownMenuUi, createDropdownMenu],
  [tooltipUi, createTooltip],
  [checkboxUi, createCheckbox],
  [choiceCardUi, createChoiceCard],
  [radioGroupUi, createRadioGroup],
  [segmentedChoiceUi, createSegmentedChoice],
  [toggleUi, createToggle],
  [dateTimeFieldUi, createDateTimeField],
  [dateTimePanelUi, createDateTimePanel],
  [segmentedBarUi, createSegmentedBar],
  [navigationUi, createNavigation],
  [pluginDirectoryUi, createPluginDirectory],
  [pluginSwitchUi, createPluginSwitch],
  [workspaceNavigationUi, createWorkspaceNavigation],
  [alertUi, createAlert],
  [confirmationPanelUi, createConfirmationPanel],
  [pageLoadingUi, createPageLoading],
  [offlineActionUi, createOfflineAction],
  [toastUi, createToast],
  [pageHeaderUi, createPageHeader],
  [iconUi, createIcon],
  [sheetUi, createSheet],
  [shellUi, createShell],
  [languageSwitcherUi, createLanguageSwitcher],
  [readerRoleSwitcherUi, createReaderRoleSwitcher],
  [tableUi, createTable],
  [cardUi, createCard],
  [filterBarUi, createFilterBar],
  [masterDetailUi, createMasterDetail],
  [chartsUi, createCharts],
  [chartsRendererUi, createChartsRenderer],
  [readingContentUi, createReadingContent],
  [readingRouteUi, createReadingRoute],
  [readingPageUi, createReadingPage],
  [readingWorkspaceUi, createReadingWorkspace],
  [collectionProjectionUi, createCollectionProjection],
  [breadcrumbUi, createBreadcrumb],
  [fileCardUi, createFileCard],
  [logViewerUi, createLogViewer],
  [pageObjectUi, createPageObject],
  [relationsUi, createRelations],
  [onboardingUi, createOnboarding],
  [markdownUi, createMarkdown],
  [mermaidUi, createMermaidUi],
  [likec4Ui, createLikeC4Ui],
  [archifyUi, createArchifyUi],
  [sourcesUi, createSources],
  [logsUi, createLogs],
  [automationsUi, createAutomationsView],
  [diagramFrameUi, createDiagramFrame],
  [sequenceViewUi, createSequenceView],
  [evidencePanelUi, createEvidencePanel],
  [statementLinkUi, createStatementLink],
  [definitionListUi, createDefinitionList],
  [dialogUi, createDialog],
  [disclosureUi, createDisclosure],
  [viewSelectorUi, createViewSelector],
  [viewToolsUi, createViewTools],
  [viewInspectorUi, createViewInspector],
  [componentInspectorUi, createComponentInspector],
  [viewOptionsUi, createViewOptions],
  [viewDescriptionUi, createViewDescription],
  [collectionViewUi, createCollectionView],
  [collectionToolsUi, createCollectionTools],
  [entityRowUi, createEntityRow],
  [collectionEntryUi, createCollectionEntry],
  [collectionActionsUi, createCollectionActions],
  [collectionMessageUi, createCollectionMessage],
  [recordPickerUi, createRecordPicker],
  [collectionPageUi, createCollectionPage],
  [entityPageUi, createEntityPage],
  [entityWorkspaceUi, createEntityWorkspace],
  [typeDefinitionUi, createTypeDefinition],
  [schemaViewUi, createSchemaView],
  [readingLayoutUi, createReadingLayout],
  [relationRailUi, createRelationRail],
  [typeAuthoringGuideUi, createTypeAuthoringGuide],
  [typeCatalogUi, createTypeCatalog],
  [dependencyViewUi, createDependencyView],
  [serverFolderPickerUi, createServerFolderPicker],
] as const;

const UI_SLOTS = UI_ENTRIES.map(([slot]) => slot);
// Most UI slot names and catalog IDs differ only by the UI prefix. Keep the
// exceptions at the composition root, where the slots are already wired.
const UI_IDS = new Map<string, string>([
  [milestoneUi.name, "milestone"],
  [taskUi.name, "task"],
  [fileUi.name, "file"],
  [personUi.name, "person"],
  [markdownUi.name, "renderer-markdown"],
  [chartsRendererUi.name, "renderer-charts"],
  [likec4Ui.name, "likec4"],
  [mermaidUi.name, "mermaid"],
  [archifyUi.name, "archify"],
  ...[
    buttonUi,
    badgeUi,
    inputUi,
    textareaUi,
    formUi,
    choiceMenuUi,
    copyKeyUi,
    actionBindingUi,
    criteriaListUi,
    fieldHeadingUi,
    recordHeaderUi,
    recordSummaryUi,
    recordTrailUi,
    progressSummaryUi,
    progressBreakdownUi,
    stageItemUi,
    stageListUi,
    workViewUi,
    workCollectionUi,
    eventFeedUi,
    recordInspectorUi,
    detailInspectorUi,
    workspaceSettingsUi,
    automationWorkspaceUi,
    readingRouteUi,
    readingPageUi,
    readingWorkspaceUi,
    collectionProjectionUi,
    dropdownMenuUi,
    tooltipUi,
    navigationUi,
    alertUi,
    confirmationPanelUi,
    pageLoadingUi,
    offlineActionUi,
    toastUi,
    pageHeaderUi,
    iconUi,
    sheetUi,
    shellUi,
    tableUi,
    collectionToolsUi,
    collectionActionsUi,
    collectionMessageUi,
    collectionEntryUi,
    entityRowUi,
    recordPickerUi,
    collectionPageUi,
    entityPageUi,
    entityWorkspaceUi,
    typeDefinitionUi,
    schemaViewUi,
    typeCatalogUi,
    inlineContentUi,
    typographyUi,
  ].map(({ name }): [string, string] => [name, name.replace("ui.", "ui-")]),
]);
const uiCatalogId = (slot: Slot): string =>
  UI_IDS.get(slot.name) ??
  (slot.name.startsWith("ui.") && !DOTTED_UI_IDS.has(slot.name) ? slot.name.slice(3) : slot.name);
const DOTTED_UI_IDS = new Set(
  [
    languageSwitcherUi,
    pluginDirectoryUi,
    pluginSwitchUi,
    workspaceNavigationUi,
    diagramFrameUi,
    sequenceViewUi,
    evidencePanelUi,
    statementLinkUi,
    definitionListUi,
    dialogUi,
    disclosureUi,
    relationsUi,
    serverFolderPickerUi,
    stackUi,
    textUi,
    typographyUi,
    inlineContentUi,
    metadataLineUi,
    syntaxTokenUi,
    technicalTextUi,
    codeFrameUi,
    traceTreeUi,
  ].map(({ name }) => name),
);
export const uiPluginIds = new Map(UI_SLOTS.map((slot) => [slot.name, uiCatalogId(slot)]));
export const entityUiSlots: ReadonlySet<string> = new Set([fileUi.name, milestoneUi.name, taskUi.name, personUi.name]);
export const essentialUiIds = [
  settingsUi,
  shellUi,
  sidebarUi,
  catalogUi,
  buttonUi,
  iconUi,
  sheetUi,
  languageSwitcherUi,
  spaceSwitcherUi,
  searchUi,
  tabsUi,
  pageHeaderUi,
  copyKeyUi,
  badgeUi,
  inputUi,
  textareaUi,
  formUi,
  disclosureUi,
  pluginDirectoryUi,
  pluginSwitchUi,
  cardUi,
  filterBarUi,
  alertUi,
  toastUi,
].map(uiCatalogId);

export function workspaceUiPlugins() {
  const plugins = UI_ENTRIES.map(([, create]) => create());
  return { plugins, slots: UI_SLOTS, grants: webGrants(plugins, UI_SLOTS) };
}

export function workspaceUiContribution(module: UiModule, template: string | undefined) {
  const views = presetViews(template);
  if (!views) return module;
  for (const [componentId, props] of [
    [homeUi.name, { ...views.home, roleSource: views.roleSource }],
    [catalogUi.name, { catalog: views.catalog }],
    [pageObjectUi.name, { relations: views.relations }],
  ] as const)
    module = withUiNodeProps(module, componentId, props);
  return withUiNodeProps(module, automationsUi.name, { automations: views.automations }, views.automationsPage);
}
