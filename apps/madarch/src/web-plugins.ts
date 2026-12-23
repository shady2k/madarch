import { OBJECT_STATUS_VARIANTS, STATUS_VARIANTS, TABLE_CONFIG } from "./web-view-config.ts";
import { PRODUCT_MANAGEMENT_PRESET } from "@madarch/plugin-product-management";
import { createAutomationsView, automationsUi } from "@madarch/plugin-automations-view";
import { createEvidencePanel, evidencePanelUi } from "@madarch/plugin-ui-evidence-panel";
import { createStatementLink, statementLinkUi } from "@madarch/plugin-ui-statement-link";
import { createSequenceView, sequenceViewUi } from "@madarch/plugin-ui-sequence-view";
import { createCatalog, catalogUi } from "@madarch/plugin-catalog";
import { createGlossary, glossaryUi } from "@madarch/plugin-glossary";
import { createSettings, settingsUi } from "@madarch/plugin-settings";
import { createTracker, trackerUi } from "@madarch/plugin-tracker";
import { personKind } from "@madarch/plugin-person";
import { TASK_TYPE_RULE } from "@madarch/plugin-task";
import { createSources, sourcesUi } from "@madarch/plugin-sources";
import { createLogs, logsUi } from "@madarch/plugin-logs";
import { createDiagramFrame, diagramFrameUi } from "@madarch/plugin-ui-diagram-frame";
import { createDefinitionList, definitionListUi } from "@madarch/plugin-ui-definition-list";
import { createSkeleton, skeletonUi } from "@madarch/plugin-ui-skeleton";
import { createDialog, dialogUi } from "@madarch/plugin-ui-dialog";
import { createDisclosure, disclosureUi } from "@madarch/plugin-ui-disclosure";
import { createViewSelector, viewSelectorUi } from "@madarch/plugin-ui-view-selector";
import { createViewTools, viewToolsUi } from "@madarch/plugin-ui-view-tools";
import { createViewInspector, viewInspectorUi } from "@madarch/plugin-ui-view-inspector";
import { createViewOptions, viewOptionsUi } from "@madarch/plugin-ui-view-options";
import { createCollectionView, collectionViewUi } from "@madarch/plugin-ui-collection-view";
import { createLanguageSwitcher, languageSwitcherUi } from "@madarch/plugin-language-switcher";
import { createSidebar, sidebarUi } from "@madarch/plugin-sidebar";
import { createHome, homeUi } from "@madarch/plugin-home";
import { createSpaceSwitcher, spaceSwitcherUi } from "@madarch/plugin-space-switcher";
import { createSearch, searchUi } from "@madarch/plugin-search";
import { createTabs, tabsUi } from "@madarch/plugin-tabs";
import { createProvenanceBadge, provenanceBadgeUi } from "@madarch/plugin-provenance-badge";
import { createThemeDefault, themeDefaultUi } from "@madarch/plugin-theme-default";
import { createButton, buttonUi } from "@madarch/plugin-ui-button";
import { createBadge, badgeUi } from "@madarch/plugin-ui-badge";
import { createInput, inputUi } from "@madarch/plugin-ui-input";
import { createTextarea, textareaUi } from "@madarch/plugin-ui-textarea";
import { createForm, formUi } from "@madarch/plugin-ui-form";
import { createChoiceMenu, choiceMenuUi } from "@madarch/plugin-ui-choice-menu";
import { createAlert, alertUi } from "@madarch/plugin-ui-alert";
import { createPageHeader, pageHeaderUi } from "@madarch/plugin-ui-page-header";
import { createIcon, iconUi } from "@madarch/plugin-ui-icon";
import { createSheet, sheetUi } from "@madarch/plugin-ui-sheet";
import { createShell, shellUi } from "@madarch/plugin-ui-shell";
import { createTable, tableUi } from "@madarch/plugin-ui-table";
import { createCard, cardUi } from "@madarch/plugin-ui-card";
import { createFilterBar, filterBarUi } from "@madarch/plugin-ui-filter-bar";
import { createMasterDetail, masterDetailUi } from "@madarch/plugin-ui-master-detail";
import { createCharts, chartsUi } from "@madarch/plugin-ui-charts";
import { createReadingContent, readingContentUi } from "@madarch/plugin-ui-reading-content";
import { createBreadcrumb, breadcrumbUi } from "@madarch/plugin-ui-breadcrumb";
import { createFileCard, fileCardUi } from "@madarch/plugin-ui-file-card";
import { createLogViewer, logViewerUi } from "@madarch/plugin-ui-log-viewer";
import { createCollection, collectionUi } from "@madarch/plugin-collection";
import { createPageObject, pageObjectUi } from "@madarch/plugin-page-object";
import { createObjectPage, objectPageUi } from "@madarch/plugin-object-page";
import { createRelations, relationsUi } from "@madarch/plugin-ui-relations";
import { createOnboarding, onboardingUi } from "@madarch/plugin-onboarding";
import { createMarkdown, markdownUi } from "@madarch/plugin-markdown";
import { createMermaidUi, mermaidUi } from "@madarch/plugin-mermaid";

type Slot = (typeof UI_SLOTS)[number];

function webGrants(slots: readonly Slot[]) {
  return {
    ...Object.fromEntries(slots.map((slot) => [slot.name, { read: [], provide: [slot] }])),
    web: { read: ["operations", ...slots], provide: [] },
  };
}

const TRACKER_CONFIG = {
  taskOperation: "task.list",
  stageOperation: "stage.list",
  moveStageOperation: "task.move-stage",
  milestoneKind: "milestone",
  taskKind: TASK_TYPE_RULE.kind,
  personKind,
  taskEntityType: "task",
  parentRelation: "partOf",
  statusField: "status",
  titleFields: ["name", "title"],
  orderField: "order",
  criteriaField: "criteria",
  criterionField: "criterion",
  dueDateField: "target_date",
  assigneeFilterField: "assignee",
  assignmentKeyField: "assignmentKey",
} as const;

const { views } = PRODUCT_MANAGEMENT_PRESET;
const UI_ENTRIES = [
  [sidebarUi, createSidebar],
  [homeUi, () => createHome().withNodeProps(homeUi.name, views.home)],
  [catalogUi, () => createCatalog().withNodeProps(catalogUi.name, { catalog: views.catalog })],
  [glossaryUi, () => createGlossary().withNodeProps(glossaryUi.name, { glossary: views.glossary }, views.glossaryPage)],
  [settingsUi, createSettings],
  [trackerUi, () => createTracker(TRACKER_CONFIG)],
  [spaceSwitcherUi, createSpaceSwitcher],
  [searchUi, createSearch],
  [tabsUi, createTabs],
  [provenanceBadgeUi, createProvenanceBadge],
  [themeDefaultUi, createThemeDefault],
  [buttonUi, createButton],
  [badgeUi, createBadge],
  [inputUi, createInput],
  [textareaUi, createTextarea],
  [formUi, createForm],
  [choiceMenuUi, createChoiceMenu],
  [alertUi, createAlert],
  [pageHeaderUi, createPageHeader],
  [iconUi, createIcon],
  [sheetUi, createSheet],
  [shellUi, createShell],
  [languageSwitcherUi, createLanguageSwitcher],
  [tableUi, createTable],
  [cardUi, createCard],
  [filterBarUi, createFilterBar],
  [masterDetailUi, createMasterDetail],
  [chartsUi, createCharts],
  [readingContentUi, createReadingContent],
  [breadcrumbUi, createBreadcrumb],
  [fileCardUi, createFileCard],
  [logViewerUi, createLogViewer],
  [
    collectionUi,
    () =>
      createCollection().withNodeProps(collectionUi.name, {
        table: TABLE_CONFIG,
        statusVariants: STATUS_VARIANTS,
        presentation: views.catalog.presentation,
      }),
  ],
  [pageObjectUi, createPageObject],
  [
    objectPageUi,
    () =>
      createObjectPage().withNodeProps("view.object", {
        evidencePanel: views.evidencePanel,
        statusVariants: OBJECT_STATUS_VARIANTS,
        statusField: TABLE_CONFIG.statusField,
        presentation: views.catalog.presentation,
        collections: views.catalog.collections,
      }),
  ],
  [relationsUi, createRelations],
  [onboardingUi, createOnboarding],
  [markdownUi, createMarkdown],
  [mermaidUi, createMermaidUi],
  [sourcesUi, () => createSources().withNodeProps(sourcesUi.name, views.sources)],
  [logsUi, createLogs],
  [
    automationsUi,
    () =>
      createAutomationsView().withNodeProps(
        automationsUi.name,
        { automations: views.automations },
        views.automationsPage,
      ),
  ],
  [diagramFrameUi, createDiagramFrame],
  [sequenceViewUi, createSequenceView],
  [evidencePanelUi, createEvidencePanel],
  [statementLinkUi, createStatementLink],
  [definitionListUi, createDefinitionList],
  [skeletonUi, createSkeleton],
  [dialogUi, createDialog],
  [disclosureUi, createDisclosure],
  [viewSelectorUi, createViewSelector],
  [viewToolsUi, createViewTools],
  [viewInspectorUi, createViewInspector],
  [viewOptionsUi, createViewOptions],
  [collectionViewUi, createCollectionView],
] as const;

const UI_SLOTS = UI_ENTRIES.map(([slot]) => slot);
export const OPTIONAL_UI_SLOTS: ReadonlySet<string> = new Set([trackerUi.name]);

export function workspaceUiPlugins() {
  return { plugins: UI_ENTRIES.map(([, create]) => create()), slots: UI_SLOTS, grants: webGrants(UI_SLOTS) };
}
