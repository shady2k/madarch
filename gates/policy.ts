import path from "node:path";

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
type Spec = [string, string, string, string, Record<string, string>?, Partial<PackagePolicy>?];
const s = (c: string): ReadonlySet<string> => new Set(c ? c.split(",") : []);
const STD: Readonly<Record<string, string>> = { ".": "./src/index.ts" };
const [API, K, CS] = ["packages/plugin-api", "packages/kernel", "packages/contracts/storage"];
const [CG, CO, APP] = ["packages/contracts/graph", "packages/contracts/operations", "apps/madarch"];
const [PG, TG, OP] = ["plugins/storage/postgres", "plugins/data/graph", "plugins/platform/operations"];
const [UI, R, RP] = ["packages/contracts/ui", "packages/contracts/renderer", "plugins/renderer/"];
const UI_S =
  "alert,element,link,mount,record,route,text,Renderer,CollectionPage,ObjectPage,RelationPanel,RelationReference,UiSlots,UiModule,UiToken,UiContribution,uiPlugin";
const [WEB, SIDEBAR, CLI] = ["plugins/interface/web", "plugins/nav/sidebar", "plugins/interface/cli"];
const [COLL, OBJECT, REL] = ["plugins/view/collection", "plugins/view/object-page", "plugins/view/relations"] as const;
const [MARKDOWN, MERMAID] = ["plugins/renderer/markdown", "plugins/renderer/mermaid"] as const;
const K_EX = {
  entry: `${K}/src/bootstrap.ts`,
  exports: { ".": "./src/bootstrap.ts" },
  externalFileOnly: { "@deepseek-ai/cordis": `${K}/src/composition.ts` },
};
const TO = { typeOnlyInternal: true };
const EI = `${API},${CG},${CO}`;
const es = (p: string, t: string): string => `${p}_TYPE_RULE,${t}Entity,entity${t},createEntity${t}`;
const [K_S, K_NPM] = ["createKernel,Kernel,KernelOptions,KernelHealth", { "@deepseek-ai/cordis": "4.2.1" }];
const PG_NPM = { pg: "8.23.1", "drizzle-orm": "0.45.4" };
const TG_NPM = { "@nicia-ai/typegraph": "0.76.0", "drizzle-orm": "0.45.4", zod: "4.6.7" };
const RM_NPM = { "@happy-dom/global-registrator": "20.14.5", dompurify: "3.3.3", mermaid: "12.0.0" };
const CR_S =
  "DiagramFormat,RenderSurface,GraphNodeData,GraphEdgeData,GraphDiagramQuery,ErdAttribute,ErdEntity,ErdRelationship,ErdDocument,RenderInput,RenderDiagnostic,RenderOutput,RendererMetadata,Renderer,RendererRegistry,renderer,mermaidRenderer,likec4Renderer,archifyRenderer,createRendererRegistry";
const APP_EX = { entry: `${APP}/src/main.ts`, exports: undefined };
const APP_INT = `${K},${API},${PG},${TG},${OP},${CLI},${WEB},${SIDEBAR},${COLL},${OBJECT},${REL},${MARKDOWN},${MERMAID},${R},${RP}likec4,${RP}archify`;
const [EA, EC, ED, ET] = ["adr", "component", "diagram", "task"].map((x) => `plugins/entity/${x}`);
const [MCP, DW] = ["plugins/interface/mcp", "plugins/preset/dev-workspace"];
const DW_S =
  "DEV_WORKSPACE_PRESET,buildSeedDataset,devWorkspace,SeedDataset,WorkspaceEdge,WorkspaceEntity,createDevWorkspace";
const API_S = "Plugin,PluginContext,PluginManifest,ServiceToken,Migration,Logger,ExtensionPoint,Disposable";
const OP_S =
  "operations,Operations,Principal,OperationContext,OperationDescriptor,OperationProvider,OperationSchema,OperationSpec,CollectionPresentation";
const SPECS: readonly Spec[] = [
  [API, "@madarch/plugin-api", API_S, ""],
  [K, "@madarch/kernel", K_S, API, K_NPM, K_EX],
  [CS, "@madarch/contract-storage", "storage,Storage", API, {}, TO],
  [CG, "@madarch/contract-graph", "graph,Graph,Scope,Change,Query,Page,ApplyOutcome", API, {}, TO],
  [CO, "@madarch/contract-operations", OP_S, API, {}, TO],
  [R, "@madarch/contract-renderer", CR_S, API, {}, TO],
  [PG, "@madarch/plugin-postgres", "createPostgres", `${API},${CS}`, PG_NPM],
  [TG, "@madarch/plugin-typegraph", "createTypeGraph", `${API},${CS},${CG}`, TG_NPM],
  [OP, "@madarch/plugin-operations", "createOperations", `${API},${CO}`, {}],
  [CLI, "@madarch/plugin-cli", "cli,createCli,runCli", `${API},${CO}`, { commander: "14.0.2" }],
  [EA ?? "", "@madarch/plugin-adr", es("ADR", "Adr"), EI],
  [EC ?? "", "@madarch/plugin-component", es("COMPONENT", "Component"), EI],
  [ED ?? "", "@madarch/plugin-diagram", es("DIAGRAM", "Diagram"), EI],
  [ET ?? "", "@madarch/plugin-task", es("TASK", "Task"), EI],
  [MCP, "@madarch/plugin-mcp", "JsonRpcResponse,McpAdapter,mcp,createMcp", `${API},${CO}`],
  [DW, "@madarch/plugin-dev-workspace", DW_S, EI],
  [UI, "@madarch/contract-ui", UI_S, `${API},${CO}`, {}, TO],
  [WEB, "@madarch/plugin-web", "createWeb", `${API},${CO},${UI}`],
  [SIDEBAR, "@madarch/plugin-sidebar", "createSidebar,sidebarUi", UI],
  [COLL, "@madarch/plugin-collection", "createCollection,collectionUi", UI],
  [OBJECT, "@madarch/plugin-object-page", "createObjectPage,objectPageUi", UI],
  [REL, "@madarch/plugin-relations", "createRelations,relationsUi", UI],
  [MARKDOWN, "@madarch/plugin-markdown", "createMarkdown,markdownUi", UI, { dompurify: "3.3.3", marked: "16.4.1" }],
  [MERMAID, "@madarch/plugin-mermaid", "createMermaid,createMermaidUi,mermaidUi", `${API},${R},${UI}`, RM_NPM],
  [`${RP}likec4`, "@madarch/plugin-likec4", "createLikeC4", `${API},${R}`, { likec4: "1.59.4" }],
  [`${RP}archify`, "@madarch/plugin-archify", "createArchify", `${API},${R},${CO}`, {}],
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
export const POLICY_BY_ENTRY: ReadonlyMap<string, PackagePolicy> = new Map(
  PACKAGES.flatMap((p) => (p.entry ? [[p.entry, p] as const] : [])),
);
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
export const TG_BACKEND_SPEC = "@nicia-ai/typegraph/adapters/drizzle/postgres";
const STORAGE_PKGS = new Set(
  "pg,postgres,sqlite,better-sqlite3,drizzle-orm,typegraph,@nicia-ai/typegraph,bun:sqlite,node:sqlite".split(","),
);
const PG_SPECS = new Set(["pg", "drizzle-orm/node-postgres"]);
const TG_SPECS = new Set(
  ["", "/schema", "/provenance", "/store", "/query", "/interchange", "/adapters/drizzle/postgres"].map(
    (x) => `@nicia-ai/typegraph${x}`,
  ),
);
export const TG_DRIZZLE_NAMED: Readonly<Record<string, string>> = {
  "drizzle-orm": "is",
  "drizzle-orm/pg-core": "PgTransaction",
};
export function isStorageRef(spec: string, res: string | null): boolean {
  const raw = nodeModulesPkg(res);
  const rp = raw?.startsWith("@types/") ? raw.slice(7) : raw;
  return STORAGE_PKGS.has(npmNameOf(spec)) || (rp !== null && STORAGE_PKGS.has(rp));
}
export function isStorageSpecAllowed(pkgDir: string | null, spec: string): boolean {
  if (pkgDir === PG) return PG_SPECS.has(spec);
  return pkgDir === TG && TG_SPECS.has(spec);
}
