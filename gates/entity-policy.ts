const waveOne = [
  "Module",
  "File",
  "Directory",
  "Symbol",
  "Table",
  "Database",
  "Repository",
  "Service",
  "Requirement",
  "UseCase",
  "Milestone",
  "OpenQuestion",
  "Rule",
  "GlossaryTerm",
  "Person",
  "Document",
  "Environment",
  "Deployment",
  "Host",
];

export function entityPluginSpecs(contracts: string, runtime: string) {
  const existing = ["Adr", "Component", "Diagram", "Task"].map((name) => {
    const prefix = name.toLowerCase();
    const symbols = `${prefix.toUpperCase()}_TYPE_RULE,${name}Entity,entity${name},createEntity${name}${name === "Adr" ? ",adrKind" : ""}`;
    const dependencies = `${contracts},${runtime}`;
    return [`plugins/entity/${prefix}`, `@madarch/plugin-${prefix}`, symbols, dependencies] as const;
  });
  const withKind = new Set([
    "Repository",
    "Directory",
    "File",
    "Module",
    "Symbol",
    "Person",
    "Document",
    "GlossaryTerm",
    "Database",
    "Table",
  ]);
  const declared = waveOne.map((name) => {
    const prefix = name.replace(/([a-z])([A-Z])/g, "$1-$2").toLowerCase();
    const kindSym = withKind.has(name) ? `,${name.slice(0, 1).toLowerCase()}${name.slice(1)}Kind` : "";
    const relSym = name === "Table" ? ",writesTableRelation" : name === "Module" ? ",moduleFolderRelation" : "";
    return [
      `plugins/entity/${prefix}`,
      `@madarch/plugin-${prefix}`,
      `entity${name},createEntity${name}${kindSym}${relSym}`,
      runtime,
    ] as const;
  });
  return [...existing, ...declared];
}

const UI_PRIM_SYMS = [
  "Alert,AlertDescription,AlertTitle,AlertVariant,Badge,BadgeVariant,Button,ButtonProps,Checkbox",
  "ChoiceCard,ChoiceDescription,ChoiceMenu,ChoiceMenuOption,ChoiceMenuProps",
  "Dialog,DialogBody,DialogClose,DialogContent,DialogDescription,DialogFooter,DialogHeader,DialogOverlay,DialogPortal,DialogPreview,DialogTitle,DialogTrigger",
  "Disclosure,DisclosureSummary",
  "DropdownMenu,DropdownMenuContent,DropdownMenuItem,DropdownMenuLabel,DropdownMenuRadioGroup,DropdownMenuRadioItem,DropdownMenuSeparator,DropdownMenuTrigger",
  "FACET_CLASSES,facetForGroup,Facet",
  "ClippedLabel,ContentsSidebar,DefinitionList,DefinitionRow,DefinitionTerm,DefinitionValue,FieldLabel,Form,PageArticle",
  "Input,CodeFrame,FileTitle,InlineGroup,Preformatted,STACK_LAYOUT,Stack,TextLink,BulletList,ListItem,OrderedList,PlainList",
  "LinkChip,MetadataLine,StatsStrip,Progress,RadioGroup,RadioGroupItem",
  "SegmentedBar,formatShare,SegmentedBarPalette,SegmentedBarProps,SegmentedBarSegment,SegmentedChoice",
  "Sheet,SheetContent,SheetTrigger,SheetSide,Skeleton,SkeletonShape,gapClasses,paddingClasses,spaceClasses,Space,SpaceAround",
  "Textarea,Toggle,ToggleProps,Tooltip,TooltipContent,TooltipProvider,TooltipTrigger",
  "Metadata,PageHeader,PageHeading,PageHeadline,PageSection,PageTitle,Paragraph,SectionTitle,SmallTitle,Text,cn",
].join(",");

const UI_PRIM_NPM = {
  "@radix-ui/react-checkbox": "1.4.1",
  "@radix-ui/react-dialog": "1.2.0",
  "@radix-ui/react-dropdown-menu": "2.1.25",
  "@radix-ui/react-progress": "1.2.1",
  "@radix-ui/react-radio-group": "1.5.1",
  "@radix-ui/react-toggle": "1.1.19",
  "@radix-ui/react-toggle-group": "1.2.1",
  "@radix-ui/react-tooltip": "1.3.0",
  "lucide-react": "1.55.0",
  react: "19.3.0",
  "react-dom": "19.3.0",
};

export function startPluginSpecs(api: string, co: string, ui: string) {
  const ws = "createWorkspace,workspaceOperations";
  const mp = "createMarketplace,marketplaceOperations";
  return [
    ["packages/ui-primitives", "@madarch/ui-primitives", UI_PRIM_SYMS, "", UI_PRIM_NPM],
    ["plugins/ui/theme-default", "@madarch/plugin-theme-default", "createThemeDefault,themeDefaultUi", ui],
    ["plugins/platform/workspace", "@madarch/plugin-workspace", ws, `${api},${co}`],
    ["plugins/platform/marketplace", "@madarch/plugin-marketplace", mp, `${api},${co}`],
    [
      "plugins/view/onboarding",
      "@madarch/plugin-onboarding",
      "createOnboarding,onboardingUi",
      `${ui},packages/ui-primitives`,
      { react: "19.3.0" },
    ],
  ] as const;
}

const COMPOSITE_UI_PLUGINS = [
  ["button", "Button", "buttonUi"],
  ["badge", "Badge", "badgeUi"],
  ["input", "Input", "inputUi"],
  ["sheet", "Sheet", "sheetUi"],
  ["table", "Table", "tableUi"],
  ["card", "Card", "cardUi"],
  ["filter-bar", "FilterBar", "filterBarUi"],
  ["master-detail", "MasterDetail", "masterDetailUi"],
  ["charts", "Charts", "chartsUi"],
  ["reading-content", "ReadingContent", "readingContentUi"],
  ["breadcrumb", "Breadcrumb", "breadcrumbUi"],
  ["file-card", "FileCard", "fileCardUi"],
  ["log-viewer", "LogViewer", "logViewerUi"],
] as const;

export function uiKitPluginSpecs(ui: string) {
  const deps = `${ui},packages/ui-primitives`;
  const react = { react: "19.3.0" };
  return [
    ["plugins/nav/sidebar", "@madarch/plugin-sidebar", "createSidebar,sidebarUi", deps, react],
    ["plugins/ui/space-switcher", "@madarch/plugin-space-switcher", "createSpaceSwitcher,spaceSwitcherUi", deps, react],
    ["plugins/ui/search", "@madarch/plugin-search", "createSearch,searchUi", deps, react],
    ["plugins/ui/tabs", "@madarch/plugin-tabs", "createTabs,tabsUi", deps, react],
    [
      "plugins/ui/provenance-badge",
      "@madarch/plugin-provenance-badge",
      "createProvenanceBadge,provenanceBadgeUi",
      deps,
      react,
    ],
    ["plugins/ui/icon", "@madarch/plugin-ui-icon", "createIcon,iconUi", ui, { "lucide-react": "1.55.0", ...react }],
    ["plugins/ui/shell", "@madarch/plugin-ui-shell", "createShell,shellUi", ui, react],
    ["plugins/view/home", "@madarch/plugin-home", "createHome,homeUi", deps, react],
    ["plugins/view/collection", "@madarch/plugin-collection", "createCollection,collectionUi", deps, react],
    ["plugins/view/object-page", "@madarch/plugin-object-page", "createObjectPage,objectPageUi", deps, react],
    ["plugins/view/relations", "@madarch/plugin-relations", "createRelations,relationsUi", deps, react],
    ...COMPOSITE_UI_PLUGINS.map(
      ([dir, pascal, token]) =>
        [`plugins/ui/${dir}`, `@madarch/plugin-ui-${dir}`, `create${pascal},${token}`, deps, react] as const,
    ),
  ] as const;
}

export const UI_KIT_APP_INT =
  "plugins/ui/button,plugins/ui/badge,plugins/ui/input,plugins/ui/icon,plugins/ui/sheet,plugins/ui/shell,plugins/ui/table,plugins/ui/card,plugins/ui/filter-bar,plugins/ui/master-detail,plugins/ui/charts,plugins/ui/reading-content,plugins/ui/breadcrumb,plugins/ui/file-card,plugins/ui/log-viewer";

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
export const PM_S = "PRODUCT_MANAGEMENT_PRESET,productManagement,createProductManagement";
