const extendedEntities =
  "SoftwareSystem CrosscuttingConcept Domain BoundedContext Contract ApiOperation StateMachine State Transition StateEvent RuntimeScenario ScenarioStep ExternalSystem Technology AcceptanceCriterion Commit TestCase TestResult Defect Release CiWorkflow CiJob Incident KnownIssue".split(
    " ",
  );
const entityDir = (name: string) => name.replace(/([a-z])([A-Z])/g, "$1-$2").toLowerCase();
const entityNames = [
  ..."Module File Directory Symbol Table Database Repository Service Requirement UseCase Milestone OpenQuestion Rule GlossaryTerm Person Block Document Environment Deployment Host".split(
    " ",
  ),
  ...extendedEntities,
];

export function entityPluginSpecs(contracts: string, runtime: string) {
  const existing = ["Adr", "Component", "Diagram", "Task"].map((name) => {
    const prefix = name.toLowerCase();
    const symbols = `${prefix.toUpperCase()}_TYPE_RULE,${name}Entity,entity${name},createEntity${name}${name === "Adr" ? ",adrKind" : ""}`;
    const dependencies = `${contracts},${runtime}`;
    return [`plugins/entity/${prefix}`, `@madarch/plugin-${prefix}`, symbols, dependencies] as const;
  });
  const withKind = new Set(
    "Repository Directory File Module Symbol Person Document GlossaryTerm Database Table".split(" "),
  );
  const declared = entityNames.map((name) => {
    const prefix = entityDir(name);
    const kindSym = withKind.has(name) ? `,${name.slice(0, 1).toLowerCase()}${name.slice(1)}Kind` : "";
    const relSym = name === "Table" ? ",writesTableRelation" : name === "Module" ? ",moduleFolderRelation" : "";
    return [
      `plugins/entity/${prefix}`,
      `@madarch/plugin-${prefix}`,
      `entity${name},createEntity${name}${kindSym}${relSym}`,
      name === "Block" ? `${contracts},${runtime}` : runtime,
    ] as const;
  });
  return [
    ...existing,
    ...declared,
    [
      "plugins/entity/statement",
      "@madarch/plugin-statement",
      "entityStatement,createEntityStatement",
      `${contracts},${runtime}`,
    ] as const,
  ];
}

export function startPluginSpecs(api: string, co: string, ui: string) {
  const [market, net] = ["packages/contracts/marketplace", "packages/contracts/network"];
  const ws = "createWorkspace,workspaceOperations";
  const mp = "createMarketplace,marketplaceOperations";
  return [
    ["plugins/ui/theme-default", "@madarch/plugin-theme-default", "createThemeDefault,themeDefaultUi", ui],
    [market, "@madarch/contract-marketplace", "CatalogItem,CatalogSnapshot,MarketplaceCatalog,marketplaceCatalog", api],
    ["plugins/platform/workspace", "@madarch/plugin-workspace", ws, `${api},${co},${market}`],
    ["plugins/platform/marketplace", "@madarch/plugin-marketplace", mp, `${api},${co},${market},${net}`],
    [
      "plugins/platform/translation",
      "@madarch/plugin-translation",
      "translation,createTranslation",
      `${api},packages/contracts/ai`,
      {},
    ],
    ["plugins/view/onboarding", "@madarch/plugin-onboarding", "createOnboarding,onboardingUi", ui, { react: "19.3.0" }],
  ] as const;
}

const COMPOSITE_UI_PLUGINS = [
  ["button", "Button", "buttonUi"],
  ["badge", "Badge", "badgeUi"],
  ["input", "Input", "inputUi"],
  ["textarea", "Textarea", "textareaUi"],
  ["form", "Form", "formUi"],
  ["alert", "Alert", "alertUi"],
  ["page-header", "PageHeader", "pageHeaderUi"],
  ["table", "Table", "tableUi"],
  ["card", "Card", "cardUi"],
  ["filter-bar", "FilterBar", "filterBarUi"],
  ["master-detail", "MasterDetail", "masterDetailUi"],
  ["charts", "Charts", "chartsUi"],
  ["reading-content", "ReadingContent", "readingContentUi"],
  ["breadcrumb", "Breadcrumb", "breadcrumbUi"],
  ["file-card", "FileCard", "fileCardUi"],
  ["log-viewer", "LogViewer", "logViewerUi"],
  ["sequence-view", "SequenceView", "sequenceViewUi"],
  ["diagram-frame", "DiagramFrame", "diagramFrameUi"],
  ["definition-list", "DefinitionList", "definitionListUi"],
  ["evidence-panel", "EvidencePanel", "evidencePanelUi"],
  ["statement-link", "StatementLink", "statementLinkUi"],
  ["skeleton", "Skeleton", "skeletonUi"],
  ["disclosure", "Disclosure", "disclosureUi"],
] as const;

function wave2PluginSpecs(ui: string, react: { react: string }) {
  return [
    [
      "plugins/ui/dialog",
      "@madarch/plugin-ui-dialog",
      "createDialog,dialogUi",
      ui,
      { "@radix-ui/react-dialog": "1.2.0", ...react },
    ],
    ["plugins/view/automations", "@madarch/plugin-automations-view", "createAutomationsView,automationsUi", ui, react],
    ["plugins/view/logs", "@madarch/plugin-logs", "createLogs,logsUi", ui, react],
    ["plugins/view/sources", "@madarch/plugin-sources", "createSources,sourcesUi", ui, react],
    ["plugins/view/relations", "@madarch/plugin-relations", "createRelations,relationsUi", ui, react],
  ] as const;
}

export function uiKitPluginSpecs(ui: string) {
  const react = { react: "19.3.0" };
  return [
    ["plugins/nav/sidebar", "@madarch/plugin-sidebar", "createSidebar,sidebarUi", ui, react],
    ["plugins/ui/space-switcher", "@madarch/plugin-space-switcher", "createSpaceSwitcher,spaceSwitcherUi", ui, react],
    ["plugins/ui/search", "@madarch/plugin-search", "createSearch,searchUi", ui, react],
    ["plugins/ui/tabs", "@madarch/plugin-tabs", "createTabs,tabsUi", ui, react],
    [
      "plugins/ui/provenance-badge",
      "@madarch/plugin-provenance-badge",
      "createProvenanceBadge,provenanceBadgeUi",
      ui,
      react,
    ],
    ["plugins/ui/icon", "@madarch/plugin-ui-icon", "createIcon,iconUi", ui, { "lucide-react": "1.55.0", ...react }],
    [
      "plugins/ui/sheet",
      "@madarch/plugin-ui-sheet",
      "createSheet,sheetUi",
      ui,
      { "@radix-ui/react-dialog": "1.2.0", ...react },
    ],
    [
      "plugins/ui/choice-menu",
      "@madarch/plugin-ui-choice-menu",
      "createChoiceMenu,choiceMenuUi",
      ui,
      { "@radix-ui/react-dropdown-menu": "2.1.25", ...react },
    ],
    ...wave2PluginSpecs(ui, react),
    ["plugins/ui/shell", "@madarch/plugin-ui-shell", "createShell,shellUi", ui, react],
    ["plugins/view/home", "@madarch/plugin-home", "createHome,homeUi", ui, react],
    ["plugins/view/collection", "@madarch/plugin-collection", "createCollection,collectionUi", ui, react],
    ["plugins/view/object-page", "@madarch/plugin-object-page", "createObjectPage,objectPageUi", ui, react],
    ...COMPOSITE_UI_PLUGINS.map(
      ([dir, pascal, token]) =>
        [`plugins/ui/${dir}`, `@madarch/plugin-ui-${dir}`, `create${pascal},${token}`, ui, react] as const,
    ),
  ] as const;
}

export const UI_KIT_APP_INT =
  "plugins/ui/button,plugins/ui/badge,plugins/ui/input,plugins/ui/textarea,plugins/ui/form,plugins/ui/choice-menu,plugins/ui/alert,plugins/ui/page-header,plugins/ui/icon,plugins/ui/sheet,plugins/ui/shell,plugins/ui/table,plugins/ui/card,plugins/ui/filter-bar,plugins/ui/master-detail,plugins/ui/charts,plugins/ui/reading-content,plugins/ui/breadcrumb,plugins/ui/file-card,plugins/ui/log-viewer,plugins/ui/disclosure,plugins/ui/dialog,plugins/ui/skeleton,plugins/ui/definition-list,plugins/ui/evidence-panel,plugins/ui/statement-link,plugins/ui/diagram-frame,plugins/ui/sequence-view";

export const NODE_BUILTIN_DIRS = new Set([
  "plugins/interface/web",
  "plugins/renderer/archify",
  "plugins/platform/workspace",
  "plugins/platform/marketplace",
  "apps/madarch",
]);

export const WEB_NPM = { react: "19.3.0", "react-dom": "19.3.0", tailwindcss: "4.3.3" };

export const NODE_BUILTINS = new Set(["node:fs", "node:path", "node:os", "node:child_process", "node:url"]);

export const DW_S =
  "DEV_WORKSPACE_PRESET,buildSeedDataset,devWorkspace,SeedDataset,WorkspaceEdge,WorkspaceEntity,createDevWorkspace";
export const EXTENDED_ENTITIES = extendedEntities.map((name) => `plugins/entity/${entityDir(name)}`).join(",");
export const PM_S = "PRODUCT_MANAGEMENT_PRESET,productManagement,createProductManagement";

export const OBJECT_SYMBOLS =
  "objectRefSchema,fieldRuleSchema,blockRefSchema,objectLayoutSchema,filterSchema,sortSchema,viewSpecSchema,rowsInputSchema,rowsResultSchema,validateView,collectionRecordSchema,queryRecordSchema,savedViewRecordSchema,saveViewInputSchema,ViewPermissions,CollectionRecord,QueryRecord,SavedViewRecord,ObjectRef,FieldRule,BlockRef,ObjectLayout,LayoutNode,Region,Scalar,JsonValue,Filter,Sort,ViewSpec,RowsInput,RowsResult";
export const OBJECT_UI_SYMBOLS =
  "BlockRef,FieldRule,Filter,JsonValue,LayoutNode,ObjectRef,Region,RowsInput,RowsResult,Sort,ViewSpec,UiBodyItem,UiDataRendererProps,UiIntent,UiLayout,UiObjectModel,UiObjectSchema,UiRelation,UiTarget,selectLayout,validateLayout,LayoutError,resolveObjectBinding,resolveObjectRole,";
