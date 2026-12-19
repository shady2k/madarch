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
const [API, K, CS, CG, CO] = [
  "packages/plugin-api",
  "packages/kernel",
  "packages/contracts/storage",
  "packages/contracts/graph",
  "packages/contracts/operations",
];
const [PG, TG, OP, APP] = ["plugins/postgres", "plugins/typegraph", "plugins/operations", "apps/madarch"];
const K_EX = {
  entry: `${K}/src/bootstrap.ts`,
  exports: { ".": "./src/bootstrap.ts" },
  externalFileOnly: { "@deepseek-ai/cordis": `${K}/src/composition.ts` },
};
const TO = { typeOnlyInternal: true };
const SPECS: readonly Spec[] = [
  [
    API,
    "@madarch/plugin-api",
    "Plugin,PluginContext,PluginManifest,ServiceToken,Migration,Logger,ExtensionPoint,Disposable",
    "",
  ],
  [
    K,
    "@madarch/kernel",
    "createKernel,Kernel,KernelOptions,KernelHealth",
    API,
    { "@deepseek-ai/cordis": "4.2.1" },
    K_EX,
  ],
  [CS, "@madarch/contract-storage", "storage,Storage", API, {}, TO],
  [CG, "@madarch/contract-graph", "graph,Graph,Scope,Change,Query,Page", API, {}, TO],
  [CO, "@madarch/contract-operations", "operations,Operations,Principal", API, {}, TO],
  [PG, "@madarch/plugin-postgres", "createPostgres", `${API},${CS}`, { pg: "8.23.1", "drizzle-orm": "0.45.4" }],
  [
    TG,
    "@madarch/plugin-typegraph",
    "createTypeGraph",
    `${API},${CS},${CG}`,
    { "@nicia-ai/typegraph": "0.76.0", "drizzle-orm": "0.45.4", zod: "4.6.7" },
  ],
  [OP, "@madarch/plugin-operations", "createOperations", `${API},${CG},${CO}`, { zod: "4.6.7" }],
  [APP, "@madarch/app", "", `${K},${API},${PG},${TG},${OP}`, {}, { entry: `${APP}/src/main.ts`, exports: undefined }],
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
  return p.length >= 3 ? p.slice(0, 2).join("/") : null;
}
const dirOrUnknown = (p: string): string => packageDirOf(p) ?? "__unknown__";
export function resolveTargetDir(file: string, spec: string, res: string | null): string | null {
  if (res && isProductPath(res)) return dirOrUnknown(res);
  if (spec.startsWith("@madarch/")) return POLICY_BY_NAME.get(npmNameOf(spec))?.dir ?? "__unknown__";
  if (spec.startsWith(".")) return dirOrUnknown(path.posix.normalize(path.posix.join(path.posix.dirname(file), spec)));
  return isProductPath(spec) ? dirOrUnknown(spec) : null;
}
export function isDeepImport(srcDir: string, spec: string, res: string | null, tgtDir: string): boolean {
  if (/^@madarch\/[^/]+\/.+/.test(spec)) return true;
  if (tgtDir === srcDir) return false;
  const tgtEntry = POLICY_BY_DIR.get(tgtDir)?.entry;
  if (res && isProductPath(res) && res !== tgtEntry) return true;
  return spec.startsWith(".") || /(packages|plugins|apps)\//.test(spec);
}
export function isExternalAllowed(pol: PackagePolicy, file: string, pkg: string): boolean {
  if (!pol.external[pkg]) return false;
  const onlyFile = pol.externalFileOnly?.[pkg];
  return onlyFile === undefined || file === onlyFile;
}
const BAD_DEP_FIELDS = ["devDependencies", "peerDependencies", "optionalDependencies"] as const;
function isAllowedDep(pol: PackagePolicy, dep: string, ver: unknown): boolean {
  if (!dep.startsWith("@madarch/")) return pol.external[dep] === ver;
  const tgt = POLICY_BY_NAME.get(dep);
  return Boolean(tgt && pol.internal.has(tgt.dir) && ver === "workspace:*");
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
