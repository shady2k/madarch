import { createEvidencePanel, evidencePanelUi } from "@madarch/plugin-ui-evidence-panel";
import { createStatementLink, statementLinkUi } from "@madarch/plugin-ui-statement-link";
import { createSequenceView, sequenceViewUi } from "@madarch/plugin-ui-sequence-view";
import { createCatalog, catalogUi } from "@madarch/plugin-catalog";
import { createGlossary, glossaryUi } from "@madarch/plugin-glossary";
import { createSettings, settingsUi } from "@madarch/plugin-settings";
import { createSources, sourcesUi } from "@madarch/plugin-sources";
import { createLogs, logsUi } from "@madarch/plugin-logs";
import { createRuns, runsUi } from "@madarch/plugin-runs";
import { createDiagramFrame, diagramFrameUi } from "@madarch/plugin-ui-diagram-frame";
import { createDefinitionList, definitionListUi } from "@madarch/plugin-ui-definition-list";
import { createSkeleton, skeletonUi } from "@madarch/plugin-ui-skeleton";
import { createDialog, dialogUi } from "@madarch/plugin-ui-dialog";
import { createDisclosure, disclosureUi } from "@madarch/plugin-ui-disclosure";
import { localizationEntry } from "@madarch/plugin-i18n";
import { createLanguageSwitcher, languageSwitcherUi } from "@madarch/plugin-language-switcher";
import { createWeb } from "@madarch/plugin-web";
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
import { createObjectPage, objectPageUi } from "@madarch/plugin-object-page";
import { createRelations, relationsUi } from "@madarch/plugin-relations";
import { createOnboarding, onboardingUi } from "@madarch/plugin-onboarding";
import { createMarkdown, markdownUi } from "@madarch/plugin-markdown";
import { createMermaidUi, mermaidUi } from "@madarch/plugin-mermaid";
import { prebuiltWebOption } from "./ui-bundle-macro.ts" with { type: "macro" };

type Host = Parameters<typeof createWeb>[0];
type Slot = NonNullable<Parameters<typeof createWeb>[1]>[number];

function webGrants(slots: readonly Slot[]) {
  return {
    ...Object.fromEntries(slots.map((slot) => [slot.name, { read: [], provide: [slot] }])),
    web: { read: ["operations", ...slots], provide: [] },
  };
}

const UI_SLOTS = [
  sidebarUi,
  homeUi,
  catalogUi,
  glossaryUi,
  settingsUi,
  spaceSwitcherUi,
  searchUi,
  tabsUi,
  provenanceBadgeUi,
  themeDefaultUi,
  buttonUi,
  badgeUi,
  inputUi,
  textareaUi,
  formUi,
  choiceMenuUi,
  alertUi,
  pageHeaderUi,
  iconUi,
  sheetUi,
  shellUi,
  languageSwitcherUi,
  tableUi,
  cardUi,
  filterBarUi,
  masterDetailUi,
  chartsUi,
  readingContentUi,
  breadcrumbUi,
  fileCardUi,
  logViewerUi,
  collectionUi,
  objectPageUi,
  relationsUi,
  onboardingUi,
  markdownUi,
  mermaidUi,
  sourcesUi,
  logsUi,
  runsUi,
  diagramFrameUi,
  sequenceViewUi,
  evidencePanelUi,
  statementLinkUi,
  definitionListUi,
  skeletonUi,
  dialogUi,
  disclosureUi,
];

const UI_PLUGINS = [
  createCatalog,
  createGlossary,
  createSettings,
  createSources,
  createLogs,
  createRuns,
  createDiagramFrame,
  createSequenceView,
  createEvidencePanel,
  createStatementLink,
  createDefinitionList,
  createSkeleton,
  createDialog,
  createDisclosure,
  createSidebar,
  createHome,
  createSpaceSwitcher,
  createSearch,
  createTabs,
  createProvenanceBadge,
  createThemeDefault,
  createButton,
  createBadge,
  createInput,
  createTextarea,
  createForm,
  createChoiceMenu,
  createAlert,
  createPageHeader,
  createIcon,
  createSheet,
  createShell,
  createLanguageSwitcher,
  createTable,
  createCard,
  createFilterBar,
  createMasterDetail,
  createCharts,
  createReadingContent,
  createBreadcrumb,
  createFileCard,
  createLogViewer,
  createCollection,
  createObjectPage,
  createRelations,
  createOnboarding,
  createMarkdown,
  createMermaidUi,
];

export function workspaceWeb(host: Pick<Host, "health" | "plugins">) {
  const webPlugin = createWeb(
    {
      ...host,
      localizationEntry,
      ...(process.env.MADARCH_LOCALE_OVERLAY ? { localeOverlay: process.env.MADARCH_LOCALE_OVERLAY } : {}),
      port: Number(process.env.MADARCH_WEB_PORT ?? 7823),
      hostname: process.env.MADARCH_WEB_HOST ?? "127.0.0.1",
      rootComponentId: "ui.shell",
      ...(process.env.MADARCH_WEB_ORIGIN ? { origin: process.env.MADARCH_WEB_ORIGIN } : {}),
      ...prebuiltWebOption(),
    },
    UI_SLOTS,
  );
  return { plugins: [...UI_PLUGINS.map((create) => create()), webPlugin], grants: webGrants(UI_SLOTS) };
}
