const extendedEntities =
  "SoftwareSystem CrosscuttingConcept Domain BoundedContext Contract ApiOperation StateMachine State Transition StateEvent RuntimeScenario ScenarioStep ExternalSystem Technology AcceptanceCriterion Commit TestCase TestResult Defect Release CiWorkflow CiJob Incident KnownIssue RuleCheck Product Goal Persona Feature Organization Team Role Note Screen DesignFrame UiComponent PullRequest ReviewFinding UserStory Hypothesis Risk TechnicalDebt Practice Skill Handoff Idea Research".split(
    " ",
  );
const entityDir = (name: string) => name.replace(/([a-z])([A-Z])/g, "$1-$2").toLowerCase();
const entityNames = [
  ..."Module File Directory Symbol Table Database Repository Service Requirement UseCase Milestone OpenQuestion Rule GlossaryTerm Account Person Block Document Environment Deployment Host".split(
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

const WITH_KIND = new Set(
  "Repository Directory File Module Symbol Account Person Document GlossaryTerm Database Table Commit".split(" "),
);
const WITH_UI = new Set(["Milestone", "Account", "Person"]);
const REACT_DEP: Record<string, string> = { react: "19.3.0" };
const NO_DEP: Record<string, string> = {};
const EXTRA_SYMS: Record<string, string> = {
  Commit: ",authoredByRelation,commitRelation",
  Database: ",databaseContainsRelation,databaseFieldKeys",
  Document: ",documentKinds,documentKindRules,documentsRelation,describesRelation",
  File: ",containsRelation,importsRelation",
  Table: ",tableFieldKeys",
};
const DECLARED_EXTRA_SYMS: Record<string, string> = {
  Table: ",writesTableRelation",
  Module: ",moduleFolderRelation",
};

function declaredDeps(name: string, contracts: string, runtime: string): string {
  if (name === "Block") return `${contracts},${runtime}`;
  return WITH_UI.has(name) ? `${runtime},packages/contracts/ui` : runtime;
}

function declaredSpec(name: string, contracts: string, runtime: string) {
  const prefix = entityDir(name);
  const lower = `${name.slice(0, 1).toLowerCase()}${name.slice(1)}`;
  const kind = WITH_KIND.has(name) ? `,${lower}Kind` : "";
  const ui = WITH_UI.has(name) ? `,${lower}Ui,create${name}Ui` : "";
  const extra = DECLARED_EXTRA_SYMS[name] ?? "";
  const syms = `entity${name},createEntity${name}${kind}${ui}${extra}${EXTRA_SYMS[name] ?? ""}`;
  return [
    `plugins/entity/${prefix}`,
    `@madarch/plugin-${prefix}`,
    syms,
    declaredDeps(name, contracts, runtime),
    WITH_UI.has(name) ? REACT_DEP : NO_DEP,
  ] as const;
}

export function entityPluginSpecs(contracts: string, runtime: string) {
  const existing = ["Adr", "Component", "Diagram", "Task"].map((name) => {
    const prefix = name.toLowerCase();
    const EXTRA: Record<string, string> = {
      Adr: ",ADR_FIELD_KEYS,ADR_MATCH_RULES,ADR_STATUSES,decidesRelation",
      Component: ",dependsOnRelation",
      Diagram: ",describesRelation",
      Task: ",implementsRelation,blocksRelation",
    };
    const syms =
      name === "Task"
        ? `TaskEntity,entityTask,createEntityTask,taskUi,createTaskUi${EXTRA[name] ?? ""}`
        : `${prefix.toUpperCase()}_TYPE_RULE,${name}Entity,entity${name},createEntity${name}${name === "Adr" ? ",adrKind" : ""}${EXTRA[name] ?? ""}`;
    const deps = `${contracts},${runtime}${name === "Task" ? ",packages/contracts/ui" : ""}`;
    return [
      `plugins/entity/${prefix}`,
      `@madarch/plugin-${prefix}`,
      syms,
      deps,
      name === "Task" ? REACT_DEP : NO_DEP,
    ] as const;
  });
  return [
    ...existing,
    ...entityNames.map((n) => declaredSpec(n, contracts, runtime)),
    [
      "plugins/entity/statement",
      "@madarch/plugin-statement",
      "entityStatement,createEntityStatement",
      `${contracts},${runtime}`,
    ] as const,
    ...viewEntitySpecs(contracts, runtime),
  ];
}

export function startPluginSpecs(api: string, ui: string, co: string) {
  return [
    ["plugins/ui/theme-default", "@madarch/plugin-theme-default", "createThemeDefault,themeDefaultUi", ui],
    [
      "packages/contracts/marketplace",
      "@madarch/contract-marketplace",
      "CatalogItem,CatalogSnapshot,ContractRef,DependentContracts,MarketplaceCatalog,WorkspacePlugin,marketplaceCatalog",
      api,
    ],
    [
      "plugins/platform/translation",
      "@madarch/plugin-translation",
      "translation,createTranslation",
      `${api},packages/contracts/ai`,
      {},
    ],
    [
      "plugins/page/onboarding",
      "@madarch/plugin-page-onboarding",
      "createOnboarding,onboardingUi",
      `${ui},${co}`,
      { react: "19.3.0" },
    ],
  ] as const;
}

const COMPOSITE_UI_NAMES =
  "button badge input textarea form alert page-header table card filter-bar master-detail charts reading-content breadcrumb file-card log-viewer sequence-view diagram-frame definition-list evidence-panel statement-link skeleton disclosure reader-role-switcher view-selector view-tools view-inspector component-inspector view-options collection-view dependency-view relations server-folder-picker action-binding criteria-list field-heading record-header record-summary record-trail view-description confirmation-panel page-loading stack text typography inline-content metadata-line syntax-token technical-text code-frame trace-tree progress-summary progress-breakdown stage-item stage-list work-view work-collection event-feed record-inspector detail-inspector workspace-settings automation-workspace reading-route reading-page reading-workspace collection-projection collection-tools entity-row collection-entry collection-actions collection-message record-picker collection-page entity-page entity-workspace type-definition schema-view type-catalog type-authoring-guide relation-rail reading-layout".split(
    " ",
  );
const pascal = (k: string) => k.replace(/(^|-)([a-z])/g, (_, __, c: string) => c.toUpperCase());
const camel = (k: string) => k.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
const COMPOSITE_UI_PLUGINS = COMPOSITE_UI_NAMES.map((dir) => [dir, pascal(dir), `${camel(dir)}Ui`] as const);
const COLLECTION_I18N_UI: ReadonlySet<string> = new Set(["collection-message", "record-picker"]);

const PAGE_SPECS = (ui: string, cob: string, co: string, react: { react: string }) =>
  [
    ["plugins/page/object", "@madarch/plugin-page-object", "createPageObject,pageObjectUi", `${ui},${cob}`, react],
    ["plugins/page/automations", "@madarch/plugin-page-automations", "createAutomationsView,automationsUi", ui, react],
    [
      "plugins/page/logs",
      "@madarch/plugin-page-logs",
      "createLogs,logsUi",
      `${ui},packages/contracts/audit,packages/contracts/event-log`,
      react,
    ],
    ["plugins/page/sources", "@madarch/plugin-page-sources", "createSources,sourcesUi", `${ui},${co}`, react],
    ["plugins/page/home", "@madarch/plugin-page-home", "createHome,homeUi", ui, react],
  ] as const;

const PLUGIN_MANAGEMENT_SPECS = (ui: string, react: { react: string }) => {
  const localizedUi = `${ui},packages/contracts/i18n`;
  return [
    [
      "plugins/ui/plugin-directory",
      "@madarch/plugin-ui-plugin-directory",
      "createPluginDirectory,pluginDirectoryUi",
      localizedUi,
      react,
    ],
    [
      "plugins/ui/plugin-switch",
      "@madarch/plugin-ui-plugin-switch",
      "createPluginSwitch,pluginSwitchUi",
      localizedUi,
      react,
    ],
    [
      "plugins/ui/workspace-navigation",
      "@madarch/plugin-ui-workspace-navigation",
      "createWorkspaceNavigation,workspaceNavigationUi",
      localizedUi,
      react,
    ],
  ] as const;
};

const I18N_UI_SPECS = (ui: string, react: { react: string }) =>
  [
    [
      "plugins/ui/offline-action",
      "@madarch/plugin-ui-offline-action",
      "createOfflineAction,offlineActionUi",
      `${ui},packages/contracts/i18n`,
      react,
    ],
    [
      "plugins/ui/copy-key",
      "@madarch/plugin-ui-copy-key",
      "createCopyKey,copyKeyUi",
      `${ui},packages/contracts/i18n`,
      react,
    ],
  ] as const;

const inlineContentSpec = (ui: string, react: { react: string }) =>
  [
    "plugins/ui/inline-content",
    "@madarch/plugin-ui-inline-content",
    "createInlineContent,inlineContentUi",
    ui,
    { marked: "16.4.1", ...react },
  ] as const;

function choiceFormSpecs(ui: string) {
  const react = { react: "19.3.0" };
  const chk = { "@radix-ui/react-checkbox": "1.4.1", ...react };
  const radio = { "@radix-ui/react-radio-group": "1.5.1", ...react };
  const tog = { "@radix-ui/react-toggle": "1.2.1", ...react };
  const seg = { "@radix-ui/react-toggle-group": "1.2.1", ...react };
  return [
    ["plugins/ui/checkbox", "@madarch/plugin-ui-checkbox", "createCheckbox,checkboxUi", ui, chk],
    ["plugins/ui/choice-card", "@madarch/plugin-ui-choice-card", "createChoiceCard,choiceCardUi", ui, react],
    ["plugins/ui/radio-group", "@madarch/plugin-ui-radio-group", "createRadioGroup,radioGroupUi", ui, radio],
    [
      "plugins/ui/segmented-choice",
      "@madarch/plugin-ui-segmented-choice",
      "createSegmentedChoice,segmentedChoiceUi",
      ui,
      seg,
    ],
    ["plugins/ui/toggle", "@madarch/plugin-ui-toggle", "createToggle,toggleUi", ui, tog],
  ] as const;
}

function dateTimeSpecs(ui: string) {
  const react = { react: "19.3.0" };
  const panel = { "react-day-picker": "10.0.3", ...react };
  const i18n = `${ui},packages/contracts/i18n`;
  return [
    [
      "plugins/ui/date-time-field",
      "@madarch/plugin-ui-date-time-field",
      "createDateTimeField,dateTimeFieldUi",
      i18n,
      react,
    ],
    [
      "plugins/ui/date-time-panel",
      "@madarch/plugin-ui-date-time-panel",
      "createDateTimePanel,dateTimePanelUi",
      i18n,
      panel,
    ],
    ["plugins/ui/segmented-bar", "@madarch/plugin-ui-segmented-bar", "createSegmentedBar,segmentedBarUi", i18n, react],
  ] as const;
}

const uiNavigationSpecs = (ui: string, react: { react: string }) =>
  [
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
    ["plugins/ui/navigation", "@madarch/plugin-ui-navigation", "createNavigation,navigationUi", ui, react],
  ] as const;

export function uiKitPluginSpecs(ui: string, cob: string, co: string) {
  const react = { react: "19.3.0" };
  const dlg = { "@radix-ui/react-dialog": "1.2.0", ...react };
  const menu = { "@radix-ui/react-dropdown-menu": "2.1.25", ...react };
  const tip = { "@radix-ui/react-tooltip": "1.2.16", ...react };
  return [
    ...uiNavigationSpecs(ui, react),
    ["plugins/ui/icon", "@madarch/plugin-ui-icon", "createIcon,iconUi", ui, { "lucide-react": "1.55.0", ...react }],
    ["plugins/ui/sheet", "@madarch/plugin-ui-sheet", "createSheet,sheetUi", ui, dlg],
    ["plugins/ui/choice-menu", "@madarch/plugin-ui-choice-menu", "createChoiceMenu,choiceMenuUi", ui, menu],
    ["plugins/ui/dropdown-menu", "@madarch/plugin-ui-dropdown-menu", "createDropdownMenu,dropdownMenuUi", ui, menu],
    ["plugins/ui/tooltip", "@madarch/plugin-ui-tooltip", "createTooltip,tooltipUi", ui, tip],
    ...choiceFormSpecs(ui),
    ...dateTimeSpecs(ui),
    ["plugins/ui/dialog", "@madarch/plugin-ui-dialog", "createDialog,dialogUi", ui, dlg],
    ["plugins/ui/shell", "@madarch/plugin-ui-shell", "createShell,shellUi", ui, react],
    ...PAGE_SPECS(ui, cob, co, react),
    ...PLUGIN_MANAGEMENT_SPECS(ui, react),
    ...I18N_UI_SPECS(ui, react),
    ["plugins/ui/toast", "@madarch/plugin-ui-toast", "createToast,toastUi", `${ui},packages/contracts/i18n`, react],
    ...COMPOSITE_UI_PLUGINS.filter(([d]) => d !== "inline-content").map(
      ([d, p, tok]) =>
        [
          `plugins/ui/${d}`,
          `@madarch/plugin-ui-${d}`,
          `create${p},${tok}`,
          COLLECTION_I18N_UI.has(d) ? `${ui},packages/contracts/i18n` : ui,
          react,
        ] as const,
    ),
    inlineContentSpec(ui, react),
  ] as const;
}

export const UI_KIT_APP_INT =
  "plugins/ui/toast,plugins/ui/button,plugins/ui/badge,plugins/ui/input,plugins/ui/textarea,plugins/ui/form,plugins/ui/choice-menu,plugins/ui/copy-key,plugins/ui/dropdown-menu,plugins/ui/tooltip,plugins/ui/plugin-directory,plugins/ui/plugin-switch,plugins/ui/alert,plugins/ui/page-header,plugins/ui/page-loading,plugins/ui/confirmation-panel,plugins/ui/offline-action,plugins/ui/icon,plugins/ui/sheet,plugins/ui/shell,plugins/ui/table,plugins/ui/card,plugins/ui/filter-bar,plugins/ui/master-detail,plugins/ui/charts,plugins/ui/reading-content,plugins/ui/breadcrumb,plugins/ui/file-card,plugins/ui/log-viewer,plugins/ui/disclosure,plugins/ui/dialog,plugins/ui/definition-list,plugins/ui/evidence-panel,plugins/ui/statement-link,plugins/ui/diagram-frame,plugins/ui/sequence-view,plugins/ui/view-description,plugins/ui/view-selector,plugins/ui/view-tools,plugins/ui/view-inspector,plugins/ui/component-inspector,plugins/ui/view-options,plugins/ui/collection-view,plugins/ui/dependency-view,plugins/ui/server-folder-picker,plugins/ui/relations,plugins/ui/workspace-navigation,plugins/ui/navigation,plugins/ui/reader-role-switcher,plugins/ui/stack,plugins/ui/text,plugins/ui/typography,plugins/ui/inline-content,plugins/ui/metadata-line,plugins/ui/syntax-token,plugins/ui/technical-text,plugins/ui/code-frame,plugins/ui/trace-tree,plugins/ui/checkbox,plugins/ui/choice-card,plugins/ui/date-time-field,plugins/ui/date-time-panel,plugins/ui/radio-group,plugins/ui/segmented-bar,plugins/ui/segmented-choice,plugins/ui/toggle,plugins/ui/action-binding,plugins/ui/criteria-list,plugins/ui/field-heading,plugins/ui/record-header,plugins/ui/record-summary,plugins/ui/record-trail,plugins/ui/progress-summary,plugins/ui/progress-breakdown,plugins/ui/stage-item,plugins/ui/stage-list,plugins/ui/work-view,plugins/ui/work-collection,plugins/ui/event-feed,plugins/ui/record-inspector,plugins/ui/detail-inspector,plugins/ui/workspace-settings,plugins/ui/automation-workspace,plugins/ui/collection-tools,plugins/ui/entity-row,plugins/ui/collection-entry,plugins/ui/collection-actions,plugins/ui/collection-message,plugins/ui/record-picker,plugins/ui/reading-route,plugins/ui/reading-page,plugins/ui/reading-workspace,plugins/ui/collection-projection,plugins/ui/collection-page,plugins/ui/entity-page,plugins/ui/entity-workspace,plugins/ui/type-definition,plugins/ui/schema-view,plugins/ui/type-catalog,plugins/ui/type-authoring-guide,plugins/ui/relation-rail,plugins/ui/reading-layout";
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
