import type { JsonObject, JsonValue } from "./scan.ts";
import { queuePluginSpecs } from "./queue-policy.ts";
import path from "node:path";
import { AI_APP_INT, aiPluginSpecs } from "./ai-policy.ts";
import * as E from "./entity-policy.ts";
import { I18N, LOCALIZATION, appEntrypoint, i18nPluginSpecs } from "./i18n-policy.ts";
import { fileStoragePluginSpecs } from "./file-storage-policy.ts";
import { FILL_APP_INT, fillPluginSpecs } from "./fill-policy.ts";
import { authPluginSpecs } from "./auth-policy.ts";
import { networkPluginSpecs } from "./network-policy.ts";
import type { PackagePolicy, Spec } from "./auth-policy.ts";
export type { PackagePolicy } from "./auth-policy.ts";
const s = (c: string): ReadonlySet<string> => new Set(c ? c.split(",") : []);
const STD: Readonly<Record<string, string>> = { ".": "./src/index.ts" };
const CA = "packages/contracts/audit";
const [API, K, CS] = ["packages/plugin-api", "packages/kernel", "packages/contracts/storage"];
const [CG, CO, CR] = ["packages/contracts/graph", "packages/contracts/operations", "packages/contracts/renderer"];
const [CR_REC, OR_PG] = ["packages/contracts/operation-receipt", "plugins/storage/operation-receipts"];
const [PG, GS, GM] = ["plugins/storage/postgres", "plugins/storage/graph", "plugins/storage/graph-memory"];
const [GR, GOP] = ["plugins/data/graph", "plugins/data/graph-operations"];
const [OP, OS, OSCOPE] = ["plugins/platform/operations", "packages/operation-spec", "packages/operation-scope"];
const [APP, CLI, WEB] = ["apps/madarch", "plugins/interface/cli", "plugins/interface/web"];
const [UI, COB] = ["packages/contracts/ui", "packages/contracts/object"];
const COB_S =
  "BlockRef,FieldRule,JsonValue,LayoutNode,ObjectBodyField,ObjectLayout,ObjectRef,RelationScope,Region,QueryFilter,QueryFilterLeaf,QuerySort,RowFieldMeta,RowsResult,ViewDensity,ViewDisplayMode,ViewSpec,extractBodyFields,extractFieldRules,extractRelationMeta,extractSchemaIdentity,isJsonValue,parseRawBodyItems,parseQueryFilter,parseQuerySort,parseViewSpec,viewSpecDefinitions,viewSpecSchema";
const UI_S =
  "cn,ColorTheme,installColorTheme,readProvenance,provenanceProps,colorTheme,UiColorTheme,createRequestId,fillTarget,DispatchField,OperationDispatch,invokeFormWrite,FACET_CLASSES,facetForGroup,UiFacet,hashHref,record,route,text,UiAlertProps,UiAlertVariant,UiAriaBool,UiBadgeProps,UiConfirmationPanelProps,UiOfflineActionProps,UiPageLoadingProps,UiBadgeVariant,UiButtonProps,UiPluginDependency,UiPluginDirectoryItem,UiPluginDirectoryProps,UiPluginSwitchProps,UiPluginSwitchState,UiNavigationPinScope,UiNavigationStorage,UiSkeletonProps,UiEventsProps,UiDiagramFrameProps,UiDialogProps,UiDisclosureProps,UiReadingContentProps,UiBreadcrumbItem,UiBreadcrumbProps,UiButtonSize,UiButtonVariant,UiServerFolderPickerItem,UiServerFolderPickerListing,UiServerFolderPickerProps,UiChoiceMenuOption,UiChoiceMenuProps,UiCopyKeyProps,UiDropdownMenuItem,UiDropdownMenuProps,UiTooltipProps,UiNavigationDepth,UiNavigationHeadingProps,UiNavigationProps,UiProjectNavigationGroup,UiProjectNavigationItem,UiProjectNavigationProps,UiFieldLabelProps,UiFormActionsProps,UiFormFieldProps,UiFormLayoutProps,UiFormProps,UiHtmlProps,UiIconProps,UiInputChangeEvent,UiInputProps,UiInputType,UiPageHeaderProps,UiRef,UiSearchProps,UiInspection,UiInspectorProps,searchCommands,UiSheetProps,UiSheetSide,UiShellLabels,UiShellProps,UiActiveTab,UiTabState,UiTarget,loadQueryHrefs,objectHrefForOperation,parseTarget,targetHref,targetKey,UiSidebarProps,UiSpaceSwitcherProps,UiTabItem,UiTabsProps,UiTextareaProps,Renderer,RelationReference,UiCollectionBinding,UiNavigationView,UiNavigationSnapshot,WorkspaceNavigation,WorkspaceNavigationView,DEFAULT_COLLECTION_VIEW,navigationViewHref,navigationViewLabel,readNavigationViews,NAVIGATION_PINS_EVENT,defaultWorkspaceNavigation,navigationPinsStorageKey,navigationViewKey,parseNavigationPins,readNavigationPins,resolveNavigationPages,resolveNavigationViews,toggledNavigationPins,writeNavigationPins,ownerPresentation,readPresentation,relationSources,resolveRelationLabel,schemaPresentation,UiPresentation,UiRelationDirection,UiRelationSourceMap,UiDataBinding,UiComponentNode,UiPageRoute,UiPageDefaultRule,UiPageNavigation,UiPageDefinition,UiObjectExtension,UiObjectCardContext,UiComponentRegion,UiComponentType,UiComponentContext,UiFramework,UiReactComponentProps,UiReactComponent,UiReactPageProps,UiReactPageComponent,UiComponentRender,UiSlots,UiRenderOptions,UiModule,UiToken,UiContribution,uiExtensions,uiPlugin,resolveObjectBinding,UiBodyItem,UiLayout,UiObjectBinding,UiObjectModel,UiObjectSchema,UiRelation,selectLayout,validateLayout,LayoutAvailable,JsonValue,LayoutNode,ObjectRef,RelationScope,QueryFilter,QuerySort,RowFieldMeta,RowsResult,ViewDensity,ViewDisplayMode,ViewSpec,staticCollection,UiCollectionViewProps,UiIntent,UiIntentKind,UiViewDescriptionProps,UiViewInspectorProps,UiViewOptionsProps,UiViewSelectorProps,UiViewToolsProps,showToast,subscribeToToasts,UiToast,UiCollectionRowControls,UiRowAction,UiRowToggle,UiWorkspaceNavigationPageOption,UiWorkspaceNavigationProps,UiWorkspaceNavigationStatus,UiWorkspaceNavigationViewOption,UiDependencyNode,UiDependencyViewProps,UiRoleDefinition,UiRoleSet,UiRoleSource,UiReaderRoleState,UiReaderRoleRuntime,roleSetFromState,roleSourceFromPages,resolveRole,orderByRole,installReaderRole,readerRole,roleExpands,UiCodeFrameLine,UiCodeFrameLineTone,UiCodeFrameProps,UiInlineContentProps,UiMetadataLineItem,UiMetadataLineProps,UiSpace,UiSpaceAround,UiStackProps,UiSyntaxTokenKind,UiSyntaxTokenProps,UiTechnicalTextProps,UiTextProps,UiTypographyProps,UiTypographyVariant,UiCheckboxProps,UiChoiceCardProps,UiDateTimeFieldProps,UiDateTimeLabels,UiDateTimePanelProps,UiRadioGroupOption,UiRadioGroupProps,UiSegmentedBarPalette,UiSegmentedBarProps,UiSegmentedBarSegment,UiSegmentedChoiceOption,UiSegmentedChoiceProps,UiToggleProps,UiDefinitionListItem,UiDefinitionListProps,UiActionBindingProps,UiCriteriaItem,UiCriteriaListProps,UiFieldHeadingProps,UiRecordHeaderProps,UiRecordSummaryItem,UiRecordSummaryProps,UiRecordTrailProps,UiAutomationWorkspaceProps,UiAutomationWorkspaceTab,UiDetailInspectorItem,UiDetailInspectorProps,UiEventFeedProps,UiProgressBreakdownProps,UiProgressLink,UiProgressMetric,UiProgressSegment,UiProgressSummaryProps,UiProgressValue,UiRecordInspectorProps,UiStageItem,UiStageItemProps,UiStageListProps,UiWorkCollectionProps,UiWorkViewProps,UiWorkspaceSettingsProps,UiWorkspaceSettingsSection,UiCollectionActionItem,UiCollectionActionsProps,UiCollectionEntryProps,UiCollectionMessageKind,UiCollectionMessageProps,UiCollectionToolsProps,UiEntityRowProps,UiRecordPickerItem,UiRecordPickerPage,UiRecordPickerProps,UiRecordPickerView,UiCollectionProjectionField,UiCollectionProjectionItem,UiCollectionProjectionProps,UiReadingHistoryItem,UiReadingPageProps,UiReadingRecord,UiReadingRouteItem,UiReadingRouteProps,UiReadingTocItem,UiReadingWorkspaceLabels,UiReadingWorkspacePage,UiReadingWorkspaceProps,UiReadingWorkspaceTab,UiCollectionPageProps,UiEntityPageProps,UiEntityWorkspaceProps,UiTemplateTitleStyle,UiTypeDefinitionProps,UiSchemaViewProps,UiTypeCatalogProps,UiTypeAuthoringSource,UiTypeAuthoringGuideProps,UiRelationRailItem,UiRelationRailGroup,UiRelationRailProps,UiReadingLayoutProps,TraceSpan,TraceTreeProps";
const [MARKDOWN, RM, RR, RCH] = [
  "plugins/renderer/markdown",
  "plugins/renderer/mermaid",
  "plugins/renderer/registry",
  "plugins/renderer/charts",
];
const GP_S = "graphOperations,createGraphOperations,progressiveReadToolSchemas";
const K_EX = {
  entry: `${K}/src/bootstrap.ts`,
  exports: { ".": "./src/bootstrap.ts" },
  externalFileOnly: { "@deepseek-ai/cordis": `${K}/src/composition.ts` },
};
const GR_NPM = { "fractional-indexing": "4.0.0" };
const GR_EX = { externalFileOnly: { "fractional-indexing": `${GR}/src/placement.ts` } };
const [TO, ER, EI] = [{ typeOnlyInternal: true }, "packages/entity-runtime", `${API},${CG},${CO},${I18N}`];
const UI_EX = { ...TO, externalTypeOnly: { react: `${UI}/src/runtime.ts` } };
const [K_S, K_NPM] = ["createKernel,Kernel,KernelOptions,KernelHealth", { "@deepseek-ai/cordis": "4.2.1" }];
const CR_S =
  "DiagramFormat,RenderSurface,GraphNodeData,GraphEdgeData,ErdAttribute,ErdEntity,ErdRelationship,ErdDocument,RenderInput,RenderDiagnostic,RenderOutput,RendererMetadata,Renderer,RendererRegistry,renderer,mermaidRenderer,likec4Renderer,archifyRenderer";
const GQ = "packages/graph-query";
const RM_NPM = { "@happy-dom/global-registrator": "20.14.5", dompurify: "3.3.3", mermaid: "12.0.0" };
const CV = "plugins/platform/contract-validator";
const [MCP, TR, PM] = ["plugins/interface/mcp", "plugins/preset/tracker", "plugins/preset/product-management"];
const APP_INT = `${CG},packages/contracts/auth,packages/contracts/event-log,packages/contracts/mcp,packages/contracts/network,packages/contracts/queue,plugins/auth/local,plugins/storage/auth,packages/contracts/marketplace,packages/contracts/marketplace-files,packages/contracts/workspace-state,plugins/storage/workspace,plugins/storage/marketplace,${LOCALIZATION},plugins/platform/automation,plugins/platform/events,plugins/queue/pg-boss,packages/contracts/automation,plugins/storage/automation,plugins/platform/automation-operations,${CO},${UI},${ER},plugins/platform/i18n,plugins/ui/language-switcher,${K},${API},${CR},${CR_REC},${AI_APP_INT},${PG},${GS},${GM},${OR_PG},${GR},${GOP},${OP},${CV},${FILL_APP_INT},plugins/platform/telemetry,plugins/platform/translation,plugins/platform/network,plugins/platform/workspace,plugins/platform/marketplace,${CLI},${WEB},${MCP},plugins/interface/webhooks,plugins/entity/service,plugins/entity/repository,plugins/entity/directory,plugins/entity/file,plugins/entity/module,plugins/entity/symbol,plugins/entity/database,plugins/entity/table,plugins/nav/sidebar,plugins/ui/space-switcher,plugins/ui/search,plugins/ui/tabs,plugins/ui/provenance-badge,plugins/ui/theme-default,${E.UI_KIT_APP_INT},plugins/page/object,plugins/page/home,plugins/page/onboarding,plugins/page/logs,plugins/page/sources,plugins/page/automations,plugins/page/catalog,plugins/page/settings,${MARKDOWN},${RM},plugins/renderer/likec4,plugins/renderer/archify,${RCH},${RR},plugins/entity/task,plugins/entity/data-collection,plugins/entity/data-query,plugins/entity/saved-view,plugins/entity/requirement,plugins/entity/use-case,plugins/entity/block,plugins/entity/statement,plugins/entity/milestone,plugins/entity/adr,plugins/entity/open-question,plugins/entity/rule,plugins/entity/rule-check,plugins/entity/diagram,plugins/entity/component,plugins/entity/glossary-term,plugins/entity/account,plugins/entity/person,plugins/entity/document,plugins/entity/environment,plugins/entity/deployment,plugins/entity/host,${E.EXTENDED_ENTITIES},${TR},plugins/preset/product-management`;
const ER_S =
  "defineEntity,entityExtensions,loadEntitySchemas,entityId,keyRelation,readNodePage,readSnapshot,rowSetHints,readRelatedIds,relationScopeInput,verifyParentAccess,buildNodeListQuery,closedListSchema,listQueryProps,safeApply,countActiveRelations,createRelationOps,filterRelations,Edge,Node,Snapshot," +
  "choices,closed,createInput,emptyInput,entityIdInput,entityProperties,evidenceInput,expectedVersion,idInput,nonBlank,pageInput,provenanceInput,searchInput,text,unpackCreate,updateInput,withPage,relationInputs";
const API_S =
  "Plugin,PluginContext,ServiceConsumer,PluginManifest,ServiceToken,Migration,Logger,ExtensionPoint,ExtensionDeclaration,ExtensionInspector,ExtensionMap,ExtensionResolver,checkExtensionGrant,extensionKey,extensionMap,extensionsChecksum,normalizeExtensions,verifyProvidedExtensions,Disposable,ServiceCall,isReleaseVersion,contractReference,snapshotManifest,requireMethods,JSON_DICTIONARY_PATTERN,MAX_JSON_DEPTH,jsonDictionary,jsonValueDefinitions,jsonValueRef";
const OP_S =
  "operations,scopedOperations,ScopedOperations,RunPrincipal,RuleAuthority,Operations,OperationScope,Principal,OperationContext,OperationDescriptor,entityBaseAttributes,EntityDependency,EntityDependencies,OperationInputFields,DispatchField,OperationDispatch,OperationProvider,OperationRegistry,EntityTypeMap,entityTypeMap,canonicalEntityTypes,legacyEntityTypes,OperationLocales,OperationSchema,OperationSpec,operationRegistry,OperationErrorCode,isOperationErrorCode,readOperationErrorCode,OperationValidationIssue,readOperationValidationIssues,PublicOperationError,operationActor,ActorContext";
const OSCOPE_S =
  "bindAuthority,isLive,canOp,scopedHost,buildReceipt,safeArgsFrom,clientOperation,clientHost,awaitWithSignal";
const CG_S =
  "graph,GRAPH_EVENTS,Graph,Scope,Justification,SupportChange,Change,Query,Page,ApplyOutcome,GraphTransaction,GraphStorage,graphStorage,OrderedEdge,NodeListRelation,NodeListSort,NodeListFilter,NodeListQuery,NodeListPage";
const WEB_CONTRACTS = `${API},${CO},${UI},${LOCALIZATION},packages/contracts/auth,packages/contracts/event-log,packages/contracts/mcp,packages/contracts/workspace-state,packages/contracts/queue`;
const SPECS: readonly Spec[] = [
  ...i18nPluginSpecs(UI, API),
  [API, "@madarch/plugin-api", API_S, ""],
  [K, "@madarch/kernel", K_S, `${API},packages/contracts/queue`, K_NPM, K_EX],
  ...queuePluginSpecs(API, CS, CO, TO),
  [CA, "@madarch/contract-audit", "Actor,Via,GrantedScope,Audit,SafeJson,AuditTarget,AuditRunResult", "", {}, TO],
  [CG, "@madarch/contract-graph", CG_S, `${API},${CA},packages/contracts/event-log`, {}, TO],
  ...authPluginSpecs(API, CS, CO, TO),
  ["packages/contracts/mcp", "@madarch/contract-mcp", "mcp", `${API},${CO}`, {}, TO],
  [CO, "@madarch/contract-operations", OP_S, `${API},${CA}`, {}, TO],
  [
    CR_REC,
    "@madarch/contract-operation-receipt",
    "OperationReceipt,ReceiptSink,operationReceipts",
    `${API},${CA}`,
    {},
    TO,
  ],
  [CR, "@madarch/contract-renderer", CR_S, API, {}, TO],
  [COB, "@madarch/contract-object", COB_S, API, {}, TO],
  [UI, "@madarch/contract-ui", UI_S, `${API},${CO},${COB},packages/contracts/workspace-state`, {}, UI_EX],
  [
    GM,
    "@madarch/plugin-graph-memory",
    "MemoryGraphSeed,createMemoryGraphStorage",
    `${API},${CG},packages/contracts/event-log`,
    {},
  ],
  [GR, "@madarch/plugin-graph", "createGraph", `${API},${CG}`, GR_NPM, GR_EX],
  [
    GOP,
    "@madarch/plugin-graph-operations",
    GP_S,
    `${API},${CG},${CO},${GQ},packages/contracts/event-log`,
    { zod: "4.6.7" },
  ],
  [GQ, "@madarch/graph-query", "progressiveReads,progressiveReadToolSchemas,snapshotOf", `${API},${CG},${CO}`],
  [OS, "@madarch/operation-spec", "OperationBase,CompiledOperation,assertBindingId,compileSpec", CO, {}, TO],
  [OSCOPE, "@madarch/operation-scope", OSCOPE_S, `${CO},${CR_REC},${CA}`, {}, TO],
  [OP, "@madarch/plugin-operations", "createOperations", `${API},${CO},${CR_REC},${OS},${OSCOPE},${CA}`, {}],
  [CV, "@madarch/plugin-contract-validator", "createContractValidator", API, { ajv: "8.17.1" }, TO],
  ["plugins/platform/telemetry", "@madarch/plugin-telemetry", "createTelemetry", API, {}, TO],
  ...aiPluginSpecs(API, CS, TO),
  ...fillPluginSpecs(API, CO, TO),
  ...networkPluginSpecs(API, TO),
  [CLI, "@madarch/plugin-cli", "runCli", `${API},${CO}`, { commander: "14.0.2" }],
  [WEB, "@madarch/plugin-web", "createWeb,PLATFORM_MODULES", WEB_CONTRACTS, E.WEB_NPM],
  [ER, "@madarch/entity-runtime", ER_S, EI],
  ...E.entityPluginSpecs(EI, ER),
  ...E.startPluginSpecs(API, UI, CO),
  ...fileStoragePluginSpecs(API, CO),
  [
    MCP,
    "@madarch/plugin-mcp",
    "runMcp,createMcp",
    `${API},${CO},packages/contracts/mcp`,
    { "@modelcontextprotocol/server": "2.6.0" },
  ],
  [TR, "@madarch/plugin-tracker", E.TRACKER_S, EI],
  [PM, "@madarch/plugin-product-management", E.PM_S, EI],
  ...E.uiKitPluginSpecs(UI, COB, CO),
  [MARKDOWN, "@madarch/plugin-markdown", "createMarkdown,markdownUi", UI, { dompurify: "3.3.3", marked: "16.4.1" }],
  [RM, "@madarch/plugin-mermaid", "createMermaid,createMermaidUi,mermaidUi", `${API},${CR},${UI}`, RM_NPM],
  [
    "plugins/renderer/likec4",
    "@madarch/plugin-likec4",
    "createLikeC4,createLikeC4Ui,likec4Ui",
    `${API},${CR},${UI}`,
    { "@likec4/core": "1.59.4", likec4: "1.59.4", react: "19.3.0", "react-dom": "19.3.0" },
  ],
  ["plugins/renderer/archify", "@madarch/plugin-archify", "createArchify", `${API},${CR}`, {}],
  [
    RCH,
    "@madarch/plugin-renderer-charts",
    "createChartsRenderer,chartsRendererUi",
    UI,
    { "d3-hierarchy": "3.1.3", "d3-shape": "3.2.1" },
  ],
  [RR, "@madarch/plugin-renderer-registry", "createRendererRegistryPlugin", `${API},${CR}`, {}],
  ["plugins/page/catalog", "@madarch/plugin-page-catalog", "createCatalog,catalogUi", UI, { react: "19.3.0" }],
  ["plugins/page/settings", "@madarch/plugin-page-settings", "createSettings,settingsUi", UI, { react: "19.3.0" }],
  [APP, "@madarch/app", "", APP_INT, { "node:fs": "builtin" }, appEntrypoint(APP)],
];
const PACKAGES: readonly PackagePolicy[] = SPECS.map(([dir, name, syms, int, external = {}, extra = {}]) => ({
  dir,
  name,
  entry: `${dir}/src/index.ts`,
  exports: STD,
  symbols: s(syms),
  internal: s(int + (/^plugins\/(entity|preset|page|ui|nav)\//.test(dir) || dir === WEB ? "," + I18N : "")),
  external,
  ...extra,
}));
export const POLICY_BY_DIR = new Map(PACKAGES.map((p) => [p.dir, p]));
const POLICY_BY_NAME = new Map(PACKAGES.map((p) => [p.name, p]));
export const POLICY_BY_ENTRY = new Map(PACKAGES.flatMap((p) => (p.entry ? [[p.entry, p] as const] : [])));
export const isProductPath = (rel: string): boolean =>
  /^(packages|plugins|apps)\//.test(rel) && !rel.includes("/node_modules/");
export const isSdkOrContract = (dir: string): boolean => dir === API || dir.startsWith("packages/contracts/");
export const npmNameOf = (spec: string): string =>
  spec.startsWith("@") ? spec.split("/").slice(0, 2).join("/") : (spec.split("/")[0] ?? spec);
export function nodeModulesPkg(res: string | null): string | null {
  const idx = res ? res.lastIndexOf("node_modules/") : -1;
  return idx >= 0 && res ? npmNameOf(res.slice(idx + 13)) : null;
}
export function packageDirOf(rel: string): string | null {
  if (!isProductPath(rel)) return null;
  const p = rel.split("/");
  if (p[0] === "packages" && p[1] === "contracts") return p.length >= 4 ? p.slice(0, 3).join("/") : null;
  if (p[0] === "plugins") return p.length >= 4 ? p.slice(0, 3).join("/") : null;
  return p.length >= 3 ? p.slice(0, 2).join("/") : null;
}
const dirOrUnknown = (p: string): string => packageDirOf(p) ?? "__unknown__";
const own = (r: Readonly<Record<string, string>> | undefined, k: string): string | undefined =>
  r && Object.hasOwn(r, k) ? r[k] : undefined;
const madarchDir = (n: string): string =>
  POLICY_BY_NAME.get(n)?.dir ?? (n === "@madarch/ui-primitives" ? "packages/ui-primitives" : "__unknown__");
export function resolveTargetDir(file: string, spec: string, res: string | null): string | null {
  if (spec.startsWith("@madarch/")) return madarchDir(npmNameOf(spec));
  if (res && isProductPath(res)) return dirOrUnknown(res);
  if (spec.startsWith(".")) return dirOrUnknown(path.posix.normalize(path.posix.join(path.posix.dirname(file), spec)));
  return isProductPath(spec) ? dirOrUnknown(spec) : null;
}
export function isDeepImport(srcDir: string, spec: string, res: string | null, tgtDir: string): boolean {
  if (tgtDir === srcDir) return /^@madarch\/[^/]+\/.+/.test(spec);
  const tgt = POLICY_BY_DIR.get(tgtDir);
  return !tgt || spec !== tgt.name || res !== tgt.entry;
}
export function isExternalAllowed(pol: PackagePolicy, file: string, pkg: string, typeOnly: boolean): boolean {
  if (typeOnly && own(pol.externalTypeOnly, pkg) === file) return true;
  if (!own(pol.external, pkg)) return false;
  return (own(pol.externalFileOnly, pkg) ?? file) === file;
}
export function isAllowedInternalDep(dir: string, dep: string, ver: JsonValue | undefined): boolean {
  const pol = POLICY_BY_DIR.get(dir);
  const tgt = POLICY_BY_NAME.get(dep);
  return Boolean(pol && tgt && pol.internal.has(tgt.dir) && ver === "workspace:*");
}
const BAD_DEP_FIELDS = ["devDependencies", "peerDependencies", "optionalDependencies"] as const;
const isAllowedDep = (pol: PackagePolicy, dep: string, ver: JsonValue | undefined): boolean =>
  dep.startsWith("@madarch/")
    ? isAllowedInternalDep(pol.dir, dep, ver)
    : own(pol.external, dep) !== undefined && ver === own(pol.external, dep);
function checkManifestDeps(pkg: JsonObject, pol: PackagePolicy, errs: Array<[string, string]>): void {
  for (const field of BAD_DEP_FIELDS) {
    for (const dep of Object.keys((pkg[field] ?? {}) as JsonObject)) errs.push(["G1/package-deps", dep]);
  }
  for (const [dep, ver] of Object.entries((pkg.dependencies ?? {}) as JsonObject)) {
    if (!isAllowedDep(pol, dep, ver)) errs.push(["G1/package-deps", dep]);
  }
}
export function checkManifest(f: string, pkg: JsonObject, pol: PackagePolicy): Array<[string, string]> {
  const errs: Array<[string, string]> = [];
  if (pkg.name !== pol.name) errs.push(["G2/package-name", typeof pkg.name === "string" ? pkg.name : ""]);
  const badExp =
    pol.exports === undefined ? pkg.exports !== undefined : JSON.stringify(pkg.exports) !== JSON.stringify(pol.exports);
  if (badExp) errs.push(["G2/closed-exports", f]);
  checkManifestDeps(pkg, pol, errs);
  return errs;
}
