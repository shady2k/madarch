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

const VIEW_ENTITIES = [
  ["data-collection", "Collection", "collection"],
  ["data-query", "Query", "query"],
  ["saved-view", "SavedView", "saved-view"],
] as const;

const viewEntitySpecs = (contracts: string, runtime: string) =>
  VIEW_ENTITIES.map(
    ([d, n, pkg]) =>
      [
        `plugins/entity/${d}`,
        `@madarch/plugin-entity-${pkg}`,
        `entity${n},createEntity${n}`,
        `${contracts},${runtime},packages/contracts/object`,
      ] as const,
  );

export function entityPluginSpecs(contracts: string, runtime: string) {
  const react = { react: "19.3.0" };
  const existing = ["Adr", "Component", "Diagram", "Task"].map((name) => {
    const prefix = name.toLowerCase();
    const uiSym = name === "Task" ? ",taskUi,createTaskUi" : "";
    const symbols = `${prefix.toUpperCase()}_TYPE_RULE,${name}Entity,entity${name},createEntity${name}${name === "Adr" ? ",adrKind" : ""}${uiSym}`;
    const dependencies = `${contracts},${runtime}${name === "Task" ? ",packages/contracts/ui" : ""}`;
    return [`plugins/entity/${prefix}`, `@madarch/plugin-${prefix}`, symbols, dependencies, ...(name === "Task" ? [react] : [])] as const;
  });
  const withKind = new Set(
    "Repository Directory File Module Symbol Person Document GlossaryTerm Database Table".split(" "),
  );
  const withUi = new Set(["Milestone", "Person"]);
  const declared = entityNames.map((name) => {
    const prefix = entityDir(name);
    const lower = `${name.slice(0, 1).toLowerCase()}${name.slice(1)}`;
    const kindSym = withKind.has(name) ? `,${lower}Kind` : "";
    const uiSym = withUi.has(name) ? `,${lower}Ui,create${name}Ui` : "";
    const relSym = name === "Table" ? ",writesTableRelation" : name === "Module" ? ",moduleFolderRelation" : "";
    const deps = name === "Block" ? `${contracts},${runtime}` : withUi.has(name) ? `${runtime},packages/contracts/ui` : runtime;
    return [
      `plugins/entity/${prefix}`,
      `@madarch/plugin-${prefix}`,
      `entity${name},createEntity${name}${kindSym}${uiSym}${relSym}`,
      deps,
      ...(withUi.has(name) ? [react] : []),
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
    ...viewEntitySpecs(contracts, runtime),
  ];
}

export function startPluginSpecs(api: string, ui: string) {
  return [
    ["plugins/ui/theme-default", "@madarch/plugin-theme-default", "createThemeDefault,themeDefaultUi", ui],
    [
      "packages/contracts/marketplace",
      "@madarch/contract-marketplace",
      "CatalogItem,CatalogSnapshot,MarketplaceCatalog,marketplaceCatalog",
      api,
    ],
    [
      "plugins/platform/translation",
      "@madarch/plugin-translation",
      "translation,createTranslation",
      `${api},packages/contracts/ai`,
      {},
    ],
    ["plugins/page/onboarding", "@madarch/plugin-page-onboarding", "createOnboarding,onboardingUi", ui, { react: "19.3.0" }],
  ] as const;
}

const COMPOSITE_UI_NAMES =
  "button badge input textarea form alert page-header table card filter-bar master-detail charts reading-content breadcrumb file-card log-viewer sequence-view diagram-frame definition-list evidence-panel statement-link skeleton disclosure view-selector view-tools view-inspector view-options collection-view relations".split(
    " ",
  );
const pascal = (k: string) => k.replace(/(^|-)([a-z])/g, (_, __, c: string) => c.toUpperCase());
const camel = (k: string) => k.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
const COMPOSITE_UI_PLUGINS = COMPOSITE_UI_NAMES.map((dir) => [dir, pascal(dir), `${camel(dir)}Ui`] as const);

function wave2PluginSpecs(ui: string, cob: string, react: { react: string }) {
  return [
    [
      "plugins/ui/dialog",
      "@madarch/plugin-ui-dialog",
      "createDialog,dialogUi",
      ui,
      { "@radix-ui/react-dialog": "1.2.0", ...react },
    ],
    ["plugins/page/object", "@madarch/plugin-page-object", "createPageObject,pageObjectUi", `${ui},${cob}`, react],
    ["plugins/page/automations", "@madarch/plugin-page-automations", "createAutomationsView,automationsUi", ui, react],
    ["plugins/page/logs", "@madarch/plugin-page-logs", "createLogs,logsUi", ui, react],
    ["plugins/page/sources", "@madarch/plugin-page-sources", "createSources,sourcesUi", ui, react],
  ] as const;
}

export function uiKitPluginSpecs(ui: string, cob: string) {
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
    ...wave2PluginSpecs(ui, cob, react),
    ["plugins/ui/shell", "@madarch/plugin-ui-shell", "createShell,shellUi", ui, react],
    ["plugins/page/home", "@madarch/plugin-page-home", "createHome,homeUi", ui, react],
    ["plugins/view/collection", "@madarch/plugin-collection", "createCollection,collectionUi", ui, react],
    ["plugins/view/object-page", "@madarch/plugin-object-page", "createObjectPage,objectPageUi", ui, react],
    ...COMPOSITE_UI_PLUGINS.map(
      ([dir, pascal, token]) =>
        [`plugins/ui/${dir}`, `@madarch/plugin-ui-${dir}`, `create${pascal},${token}`, ui, react] as const,
    ),
  ] as const;
}

export const UI_KIT_APP_INT =
  "plugins/ui/button,plugins/ui/badge,plugins/ui/input,plugins/ui/textarea,plugins/ui/form,plugins/ui/choice-menu,plugins/ui/alert,plugins/ui/page-header,plugins/ui/icon,plugins/ui/sheet,plugins/ui/shell,plugins/ui/table,plugins/ui/card,plugins/ui/filter-bar,plugins/ui/master-detail,plugins/ui/charts,plugins/ui/reading-content,plugins/ui/breadcrumb,plugins/ui/file-card,plugins/ui/log-viewer,plugins/ui/disclosure,plugins/ui/dialog,plugins/ui/skeleton,plugins/ui/definition-list,plugins/ui/evidence-panel,plugins/ui/statement-link,plugins/ui/diagram-frame,plugins/ui/sequence-view,plugins/ui/view-selector,plugins/ui/view-tools,plugins/ui/view-inspector,plugins/ui/view-options,plugins/ui/collection-view,plugins/ui/relations";

export const NODE_BUILTIN_DIRS = new Set([
  "plugins/interface/web",
  "plugins/renderer/archify",
  "plugins/storage/workspace",
  "plugins/storage/marketplace",
  "apps/madarch",
]);

export const WEB_NPM = { react: "19.3.0", "react-dom": "19.3.0", tailwindcss: "4.3.3" };

export const NODE_BUILTINS = new Set(["node:fs", "node:path", "node:os", "node:child_process", "node:url"]);

export const DW_S =
  "DEV_WORKSPACE_PRESET,buildSeedDataset,devWorkspace,SeedDataset,WorkspaceEdge,WorkspaceEntity,createDevWorkspace";
export const EXTENDED_ENTITIES = extendedEntities.map((name) => `plugins/entity/${entityDir(name)}`).join(",");
export const PM_S = "PRODUCT_MANAGEMENT_PRESET,productManagement,createProductManagement";
