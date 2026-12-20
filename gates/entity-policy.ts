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
    const dependencies = name === "Component" ? `${contracts},${runtime}` : contracts;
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

export function startPluginSpecs(api: string, co: string, ui: string) {
  const ws = "createWorkspace,createWorkspaceStore,workspaceOperations";
  const mp = "createMarketplace,marketplaceOperations";
  const uiPrimSyms = [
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
  const uiPrimNpm = {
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
  return [
    ["packages/ui-primitives", "@madarch/ui-primitives", uiPrimSyms, "", uiPrimNpm],
    ["plugins/ui/theme-default", "@madarch/plugin-theme-default", "createThemeDefault,themeDefaultUi", ui],
    ["plugins/platform/workspace", "@madarch/plugin-workspace", ws, `${api},${co}`],
    ["plugins/platform/marketplace", "@madarch/plugin-marketplace", mp, `${api},${co}`],
    ["plugins/view/onboarding", "@madarch/plugin-onboarding", "createOnboarding,onboardingUi", ui],
  ] as const;
}

export const NODE_BUILTIN_DIRS = new Set([
  "plugins/interface/web",
  "plugins/renderer/archify",
  "plugins/platform/workspace",
  "plugins/platform/marketplace",
  "apps/madarch",
]);

export const WEB_NPM = { react: "19.3.0", "react-dom": "19.3.0", tailwindcss: "4.3.3" };

export const NODE_BUILTINS = new Set(["node:fs", "node:path", "node:os", "node:child_process", "node:url"]);
