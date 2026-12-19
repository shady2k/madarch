import path from "node:path";
import { entityPluginSpecs } from "./entity-policy.ts";
import { FILL_APP_INT, RENDERER_SPECS, VIEW_SPECS, fillPluginSpecs } from "./fill-policy.ts";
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
const [STD, API, K, CS] = [
  { ".": "./src/index.ts" },
  "packages/plugin-api",
  "packages/kernel",
  "packages/contracts/storage",
];
const [CG, CO, CR, APP] = [
  "packages/contracts/graph",
  "packages/contracts/operations",
  "packages/contracts/renderer",
  "apps/madarch",
];
const [PG, GS, GR, GOP] = [
  "plugins/storage/postgres",
  "plugins/storage/graph",
  "plugins/data/graph",
  "plugins/data/graph-operations",
];
const [OP, CLI, WEB, UI] = [
  "plugins/platform/operations",
  "plugins/interface/cli",
  "plugins/interface/web",
  "packages/contracts/ui",
];
const UI_S =
  "alert,element,link,mount,record,route,text,Renderer,HomePage,CollectionPage,ObjectPage,RelationPanel,RelationReference,UiDataBinding,UiComponentNode,UiPageDefinition,UiComponentContext,UiComponentRender,UiSlots,UiModule,UiToken,UiContribution,uiPlugin";
const K_EX = {
  entry: `${K}/src/bootstrap.ts`,
  exports: { ".": "./src/bootstrap.ts" },
  externalFileOnly: { "@deepseek-ai/cordis": `${K}/src/composition.ts` },
};
const [TO, ER, EI, K_S, K_NPM] = [
  { typeOnlyInternal: true },
  "packages/entity-runtime",
  `${API},${CG},${CO}`,
  "createKernel,Kernel,KernelOptions,KernelHealth",
  { "@deepseek-ai/cordis": "4.2.1" },
];
const CR_S =
  "DiagramFormat,RenderSurface,GraphNodeData,GraphEdgeData,GraphDiagramQuery,ErdAttribute,ErdEntity,ErdRelationship,ErdDocument,RenderInput,RenderDiagnostic,RenderOutput,RendererMetadata,Renderer,RendererRegistry,renderer,mermaidRenderer,likec4Renderer,archifyRenderer,createRendererRegistry";
const [PG_NPM, GOP_NPM] = [{ pg: "8.23.1" }, { zod: "4.6.7" }];
const [MCP, DW, PM] = ["plugins/interface/mcp", "plugins/preset/dev-workspace", "plugins/preset/product-management"];
const APP_INT = `${K},${API},${CR},${PG},${GS},${GR},${GOP},${OP},${FILL_APP_INT},${CLI},${WEB},plugins/nav/sidebar,plugins/ui/space-switcher,plugins/ui/search,plugins/ui/tabs,plugins/ui/provenance-badge,plugins/view/home,plugins/view/collection,plugins/view/object-page,plugins/view/relations,plugins/renderer/markdown,plugins/renderer/mermaid,plugins/renderer/likec4,plugins/renderer/archify,plugins/entity/task,plugins/entity/requirement,plugins/entity/use-case,plugins/entity/milestone,plugins/entity/adr,plugins/entity/diagram,plugins/entity/component,${DW},plugins/preset/product-management`;
const ER_S = "defineEntity,loadEntitySchemas,entityId,keyRelation,readSnapshot,Edge,Node,Snapshot";
const DW_S =
  "DEV_WORKSPACE_PRESET,buildSeedDataset,devWorkspace,SeedDataset,WorkspaceEdge,WorkspaceEntity,createDevWorkspace";
const PM_S = "PRODUCT_MANAGEMENT_PRESET,productManagement,createProductManagement";
const API_S = "Plugin,PluginContext,PluginManifest,ServiceToken,Migration,Logger,ExtensionPoint,Disposable";
const OP_S =
  "operations,Operations,Principal,OperationContext,OperationDescriptor,OperationProvider,OperationSchema,OperationSpec,CollectionPresentation";
const CG_S =
  "graph,Graph,Scope,Justification,SupportChange,Change,Query,Page,ApplyOutcome,GraphTransaction,GraphStorage";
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
  [GS, "@madarch/plugin-graph-storage", "postgresGraphStorage", `${API},${CS},${CG}`, {}],
  [GR, "@madarch/plugin-graph", "createGraph", `${API},${CG}`, {}],
  [GOP, "@madarch/plugin-graph-operations", "graphOperations,createGraphOperations", `${API},${CG},${CO}`, GOP_NPM],
  [OP, "@madarch/plugin-operations", "createOperations", `${API},${CO}`, {}],
  ...fillPluginSpecs(API, CG, CO, TO),
  [CLI, "@madarch/plugin-cli", "cli,createCli,runCli", `${API},${CO}`, { commander: "14.0.2" }],
  [WEB, "@madarch/plugin-web", "createWeb", `${API},${CO},${UI}`],
  [ER, "@madarch/entity-runtime", ER_S, EI],
  ...entityPluginSpecs(EI, ER),
  [MCP, "@madarch/plugin-mcp", "JsonRpcResponse,McpAdapter,mcp,createMcp", `${API},${CO}`],
  [DW, "@madarch/plugin-dev-workspace", DW_S, EI],
  [PM, "@madarch/plugin-product-management", PM_S, EI],
  ...VIEW_SPECS.map(([d, n, s]) => [d, n, s, UI] as const),
  ...RENDERER_SPECS,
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
const isAllowedDep = (pol: PackagePolicy, dep: string, ver: unknown): boolean =>
  dep.startsWith("@madarch/")
    ? isAllowedInternalDep(pol.dir, dep, ver)
    : own(pol.external, dep) === ver && ver !== undefined;
function checkManifestDeps(pkg: Record<string, unknown>, pol: PackagePolicy, errs: Array<[string, string]>): void {
  for (const f of BAD_DEP_FIELDS)
    for (const d of Object.keys((pkg[f] ?? {}) as Record<string, unknown>)) errs.push(["G1/package-deps", d]);
  for (const [d, v] of Object.entries((pkg.dependencies ?? {}) as Record<string, unknown>))
    if (!isAllowedDep(pol, d, v)) errs.push(["G1/package-deps", d]);
}
export function checkManifest(f: string, pkg: Record<string, unknown>, pol: PackagePolicy): Array<[string, string]> {
  const errs: Array<[string, string]> = [];
  if (pkg.name !== pol.name) errs.push(["G2/package-name", typeof pkg.name === "string" ? pkg.name : ""]);
  if (
    pol.exports === undefined ? pkg.exports !== undefined : JSON.stringify(pkg.exports) !== JSON.stringify(pol.exports)
  )
    errs.push(["G2/closed-exports", f]);
  checkManifestDeps(pkg, pol, errs);
  return errs;
}
const STORAGE_PKGS = new Set(
  "pg,postgres,sqlite,better-sqlite3,drizzle-orm,typegraph,@nicia-ai/typegraph,bun:sqlite,node:sqlite".split(","),
);
export const isStorageRef = (spec: string, res: string | null): boolean => {
  const raw = nodeModulesPkg(res),
    rp = raw?.startsWith("@types/") ? raw.slice(7) : raw;
  return STORAGE_PKGS.has(npmNameOf(spec)) || (rp !== null && STORAGE_PKGS.has(rp));
};
export function isStorageSpecAllowed(pkgDir: string | null, spec: string): boolean {
  return pkgDir === PG && spec === "pg";
}
