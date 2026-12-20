import path from "node:path";
import { entityPluginSpecs, startPluginSpecs, WEB_NPM } from "./entity-policy.ts";
import { FILL_APP_INT, fillPluginSpecs } from "./fill-policy.ts";
export interface PackagePolicy {
  readonly dir: string;
  readonly name: string;
  readonly entry?: string;
  readonly exports: Readonly<Record<string, string>> | undefined;
  readonly symbols: ReadonlySet<string>;
  readonly internal: ReadonlySet<string>;
  readonly typeOnlyInternal?: boolean;
  readonly external: Readonly<Record<string, string>>;
  readonly externalFileOnly?: Readonly<Record<string, string>>;
}
type Spec = readonly [string, string, string, string, Record<string, string>?, Partial<PackagePolicy>?];
const s = (c: string): ReadonlySet<string> => new Set(c ? c.split(",") : []);
const STD: Readonly<Record<string, string>> = { ".": "./src/index.ts" };
const [API, K, CS] = ["packages/plugin-api", "packages/kernel", "packages/contracts/storage"];
const [CG, CO, CR, APP] = [
  "packages/contracts/graph",
  "packages/contracts/operations",
  "packages/contracts/renderer",
  "apps/madarch",
];
const [PG, GS, GM] = ["plugins/storage/postgres", "plugins/storage/graph", "plugins/storage/graph-memory"];
const [GR, GOP] = ["plugins/data/graph", "plugins/data/graph-operations"];
const [OP, CLI, WEB] = ["plugins/platform/operations", "plugins/interface/cli", "plugins/interface/web"];
const UI = "packages/contracts/ui";
const UI_S =
  "alert,element,link,mount,record,route,text,Renderer,HomePage,CollectionPage,ObjectPage,OnboardingPage,RelationPanel,RelationReference,UiDataBinding,UiComponentNode,UiPageDefinition,UiComponentContext,UiFramework,UiReactComponentProps,UiReactComponent,UiReactPageProps,UiReactPageComponent,UiComponentRender,UiSlots,UiModule,UiToken,UiContribution,uiPlugin";
const [MARKDOWN, RM, RR] = ["plugins/renderer/markdown", "plugins/renderer/mermaid", "plugins/renderer/registry"];
const K_EX = {
  entry: `${K}/src/bootstrap.ts`,
  exports: { ".": "./src/bootstrap.ts" },
  externalFileOnly: { "@deepseek-ai/cordis": `${K}/src/composition.ts` },
};
const [TO, ER, EI] = [{ typeOnlyInternal: true }, "packages/entity-runtime", `${API},${CG},${CO}`];
const [K_S, K_NPM] = ["createKernel,Kernel,KernelOptions,KernelHealth", { "@deepseek-ai/cordis": "4.2.1" }];
const CR_S =
  "DiagramFormat,RenderSurface,GraphNodeData,GraphEdgeData,GraphDiagramQuery,ErdAttribute,ErdEntity,ErdRelationship,ErdDocument,RenderInput,RenderDiagnostic,RenderOutput,RendererMetadata,Renderer,RendererRegistry,renderer,mermaidRenderer,likec4Renderer,archifyRenderer";
const PG_NPM = { pg: "8.23.1" };
const [GQ, GOP_NPM] = ["packages/graph-query", { zod: "4.6.7" }];
const RM_NPM = { "@happy-dom/global-registrator": "20.14.5", dompurify: "3.3.3", mermaid: "12.0.0" };
const RL_NPM = { likec4: "1.59.4" };
const [MCP, DW, PM] = ["plugins/interface/mcp", "plugins/preset/dev-workspace", "plugins/preset/product-management"];
const APP_INT = `${K},${API},${CR},${PG},${GS},${GM},${GR},${GOP},${OP},${FILL_APP_INT},plugins/platform/workspace,plugins/platform/marketplace,${CLI},${WEB},${MCP},plugins/entity/service,plugins/entity/repository,plugins/entity/directory,plugins/entity/file,plugins/entity/module,plugins/entity/symbol,plugins/entity/database,plugins/entity/table,plugins/nav/sidebar,plugins/ui/space-switcher,plugins/ui/search,plugins/ui/tabs,plugins/ui/provenance-badge,plugins/ui/theme-default,plugins/view/home,plugins/view/collection,plugins/view/object-page,plugins/view/relations,plugins/view/onboarding,${MARKDOWN},${RM},plugins/renderer/likec4,plugins/renderer/archify,${RR},plugins/entity/task,plugins/entity/requirement,plugins/entity/use-case,plugins/entity/milestone,plugins/entity/adr,plugins/entity/diagram,plugins/entity/component,plugins/entity/glossary-term,plugins/entity/person,plugins/entity/document,plugins/entity/environment,plugins/entity/deployment,plugins/entity/host,${DW},plugins/preset/product-management`;
const ER_S = "defineEntity,loadEntitySchemas,entityId,keyRelation,readSnapshot,Edge,Node,Snapshot";
const DW_S =
  "DEV_WORKSPACE_PRESET,buildSeedDataset,devWorkspace,SeedDataset,WorkspaceEdge,WorkspaceEntity,createDevWorkspace";
const PM_S = "PRODUCT_MANAGEMENT_PRESET,productManagement,createProductManagement";
const API_S = "Plugin,PluginContext,PluginManifest,ServiceToken,Migration,Logger,ExtensionPoint,Disposable";
const OP_S =
  "operations,Operations,OperationScope,Principal,OperationContext,OperationDescriptor,OperationProvider,OperationRegistry,OperationSchema,OperationSpec,CollectionPresentation,operationRegistry";
const CG_S =
  "graph,Graph,Scope,Justification,SupportChange,Change,Query,Page,ApplyOutcome,GraphTransaction,GraphStorage,graphStorage";
const APP_EX = { entry: `${APP}/src/main.ts`, exports: undefined };
const SPECS: readonly Spec[] = [
  [API, "@madarch/plugin-api", API_S, ""],
  [K, "@madarch/kernel", K_S, API, K_NPM, K_EX],
  [CS, "@madarch/contract-storage", "storage,Storage", API, {}, TO],
  [CG, "@madarch/contract-graph", CG_S, API, {}, TO],
  [CO, "@madarch/contract-operations", OP_S, API, {}, TO],
  [CR, "@madarch/contract-renderer", CR_S, API, {}, TO],
  [UI, "@madarch/contract-ui", UI_S, `${API},${CO}`, {}, TO],
  [PG, "@madarch/plugin-postgres", "createPostgres", `${API},${CS}`, PG_NPM],
  [GS, "@madarch/plugin-graph-storage", "createPostgresGraphStorage", `${API},${CS},${CG}`, {}],
  [GM, "@madarch/plugin-graph-memory", "MemoryGraphSeed,createMemoryGraphStorage", `${API},${CG}`, {}],
  [GR, "@madarch/plugin-graph", "createGraph", `${API},${CG}`, {}],
  [
    GOP,
    "@madarch/plugin-graph-operations",
    "graphOperations,createGraphOperations",
    `${API},${CG},${CO},${GQ}`,
    GOP_NPM,
  ],
  [GQ, "@madarch/graph-query", "progressiveReads,snapshotOf", `${CG},${CO}`, GOP_NPM],
  [OP, "@madarch/plugin-operations", "createOperations", `${API},${CO}`, {}],
  ...fillPluginSpecs(API, CG, CO, TO),
  [CLI, "@madarch/plugin-cli", "cli,createCli,runCli", `${API},${CO}`, { commander: "14.0.2" }],
  [WEB, "@madarch/plugin-web", "createWeb,PLATFORM_MODULES", `${API},${CO},${UI},packages/ui-primitives`, WEB_NPM],
  [ER, "@madarch/entity-runtime", ER_S, EI],
  ...entityPluginSpecs(EI, ER),
  ...startPluginSpecs(API, CO, UI),
  [MCP, "@madarch/plugin-mcp", "JsonRpcResponse,McpAdapter,mcp,createMcp", `${API},${CO}`],
  [DW, "@madarch/plugin-dev-workspace", DW_S, EI],
  [PM, "@madarch/plugin-product-management", PM_S, EI],
  ["plugins/nav/sidebar", "@madarch/plugin-sidebar", "createSidebar,sidebarUi", UI],
  ["plugins/ui/space-switcher", "@madarch/plugin-space-switcher", "createSpaceSwitcher,spaceSwitcherUi", UI],
  ["plugins/ui/search", "@madarch/plugin-search", "createSearch,searchUi", UI],
  ["plugins/ui/tabs", "@madarch/plugin-tabs", "createTabs,tabsUi", UI],
  ["plugins/ui/provenance-badge", "@madarch/plugin-provenance-badge", "createProvenanceBadge,provenanceBadgeUi", UI],
  ["plugins/view/home", "@madarch/plugin-home", "createHome,homeUi", UI],
  ["plugins/view/collection", "@madarch/plugin-collection", "createCollection,collectionUi", UI],
  ["plugins/view/object-page", "@madarch/plugin-object-page", "createObjectPage,objectPageUi", UI],
  ["plugins/view/relations", "@madarch/plugin-relations", "createRelations,relationsUi", UI],
  [MARKDOWN, "@madarch/plugin-markdown", "createMarkdown,markdownUi", UI, { dompurify: "3.3.3", marked: "16.4.1" }],
  [RM, "@madarch/plugin-mermaid", "createMermaid,createMermaidUi,mermaidUi", `${API},${CR},${UI}`, RM_NPM],
  ["plugins/renderer/likec4", "@madarch/plugin-likec4", "createLikeC4", `${API},${CR}`, RL_NPM],
  ["plugins/renderer/archify", "@madarch/plugin-archify", "createArchify", `${API},${CR},${CO}`, {}],
  [RR, "@madarch/plugin-renderer-registry", "createRendererRegistryPlugin", `${API},${CR}`, {}],
  [APP, "@madarch/app", "", APP_INT, {}, APP_EX],
];
const PACKAGES: readonly PackagePolicy[] = SPECS.map(([dir, name, syms, int, external = {}, extra = {}]) => ({
  dir,
  name,
  entry: `${dir}/src/index.ts`,
  exports: STD,
  symbols: s(syms),
  internal: s(int),
  external,
  ...extra,
}));
export const POLICY_BY_DIR: ReadonlyMap<string, PackagePolicy> = new Map(PACKAGES.map((p) => [p.dir, p]));
const POLICY_BY_NAME: ReadonlyMap<string, PackagePolicy> = new Map(PACKAGES.map((p) => [p.name, p]));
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
export function resolveTargetDir(file: string, spec: string, res: string | null): string | null {
  if (spec.startsWith("@madarch/")) return POLICY_BY_NAME.get(npmNameOf(spec))?.dir ?? "__unknown__";
  if (res && isProductPath(res)) return dirOrUnknown(res);
  if (spec.startsWith(".")) return dirOrUnknown(path.posix.normalize(path.posix.join(path.posix.dirname(file), spec)));
  return isProductPath(spec) ? dirOrUnknown(spec) : null;
}
export function isDeepImport(srcDir: string, spec: string, res: string | null, tgtDir: string): boolean {
  if (tgtDir === srcDir) return /^@madarch\/[^/]+\/.+/.test(spec);
  const tgt = POLICY_BY_DIR.get(tgtDir);
  return !tgt || spec !== tgt.name || res !== tgt.entry;
}
export function isExternalAllowed(pol: PackagePolicy, file: string, pkg: string): boolean {
  if (!own(pol.external, pkg)) return false;
  const onlyFile = own(pol.externalFileOnly, pkg);
  return onlyFile === undefined || file === onlyFile;
}
export function isAllowedInternalDep(dir: string, dep: string, ver: unknown): boolean {
  const pol = POLICY_BY_DIR.get(dir);
  const tgt = POLICY_BY_NAME.get(dep);
  return Boolean(pol && tgt && pol.internal.has(tgt.dir) && ver === "workspace:*");
}
const BAD_DEP_FIELDS = ["devDependencies", "peerDependencies", "optionalDependencies"] as const;
function isAllowedDep(pol: PackagePolicy, dep: string, ver: unknown): boolean {
  if (!dep.startsWith("@madarch/")) {
    const want = own(pol.external, dep);
    return want !== undefined && ver === want;
  }
  return isAllowedInternalDep(pol.dir, dep, ver);
}
function checkManifestDeps(pkg: Record<string, unknown>, pol: PackagePolicy, errs: Array<[string, string]>): void {
  for (const field of BAD_DEP_FIELDS) {
    for (const dep of Object.keys((pkg[field] ?? {}) as Record<string, unknown>)) errs.push(["G1/package-deps", dep]);
  }
  for (const [dep, ver] of Object.entries((pkg.dependencies ?? {}) as Record<string, unknown>)) {
    if (!isAllowedDep(pol, dep, ver)) errs.push(["G1/package-deps", dep]);
  }
}
export function checkManifest(f: string, pkg: Record<string, unknown>, pol: PackagePolicy): Array<[string, string]> {
  const errs: Array<[string, string]> = [];
  if (pkg.name !== pol.name) errs.push(["G2/package-name", typeof pkg.name === "string" ? pkg.name : ""]);
  const badExp =
    pol.exports === undefined ? pkg.exports !== undefined : JSON.stringify(pkg.exports) !== JSON.stringify(pol.exports);
  if (badExp) errs.push(["G2/closed-exports", f]);
  checkManifestDeps(pkg, pol, errs);
  return errs;
}
