import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { loadTsOptions, readJson, walkFiles } from "./scan.ts";
import { isSdkCall, resolveUrlEntry, scanPluginIndex, type ContractSymbol, type TypeInfo } from "./sdk-symbols.ts";
export type { ContractSymbol };

export interface SdkProgram {
  readonly root: string;
  readonly program: ts.Program;
  readonly checker: ts.TypeChecker;
  readonly pluginFiles: readonly string[];
  readonly contractPkgs: ReadonlySet<string>;
  readonly themePkgs: ReadonlySet<string>;
  readonly resolveContractSymbol: (sym: ts.Symbol | undefined) => ContractSymbol | undefined;
  readonly resolveComponent: (id: string) => readonly ContractSymbol[];
  readonly isSdkComponentCall: (node: ts.CallExpression) => boolean;
  readonly typeInfo: (type: ts.Type) => TypeInfo;
}

const PLUGIN_FILE_RE = /^plugins\/[^/]+\/[^/]+\//;
const CODE_EXTS = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".cjs", ".mjs"]);

function norm(root: string, file: string): string {
  const realRoot = fs.realpathSync(root);
  const abs = path.isAbsolute(file) ? file : path.resolve(realRoot, file);
  const real = fs.existsSync(abs) ? fs.realpathSync(abs) : abs;
  return path.relative(realRoot, real).split(path.sep).join("/");
}

function discoverContracts(root: string): { dirs: Map<string, string>; entries: string[] } {
  const dirs = new Map<string, string>();
  const entries: string[] = [];
  const candidates = ["packages/plugin-api"];
  const contractsDir = path.join(root, "packages/contracts");
  if (fs.existsSync(contractsDir)) {
    for (const name of fs.readdirSync(contractsDir).sort()) candidates.push(`packages/contracts/${name}`);
  }
  for (const rel of candidates) {
    const pkgPath = path.join(root, rel, "package.json");
    const entry = path.join(root, rel, "src/index.ts");
    if (!fs.existsSync(pkgPath) || !fs.existsSync(entry)) continue;
    const pkgName = readJson(pkgPath).name;
    if (typeof pkgName !== "string") continue;
    dirs.set(`${rel}/`, pkgName);
    entries.push(path.resolve(root, `${rel}/src/index.ts`));
  }
  return { dirs, entries };
}

function unwrapAlias(sym: ts.Symbol, checker: ts.TypeChecker): ts.Symbol {
  return sym.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(sym) : sym;
}

function packageOfDecl(decl: ts.Declaration, root: string, dirs: ReadonlyMap<string, string>): string | undefined {
  const rel = norm(root, decl.getSourceFile().fileName);
  for (const [prefix, pkg] of dirs) if (rel.startsWith(prefix)) return pkg;
  return undefined;
}

function computeTypeInfo(checker: ts.TypeChecker, rawType: ts.Type): TypeInfo {
  const type = checker.getNonNullableType(rawType);
  const open =
    Boolean(type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) ||
    checker.getIndexInfoOfType(type, ts.IndexKind.String) !== undefined;
  return { members: new Set(checker.getPropertiesOfType(type).map((p) => p.name)), open };
}

function addExport(
  exp: ts.Symbol,
  pkg: string,
  root: string,
  dirs: ReadonlyMap<string, string>,
  checker: ts.TypeChecker,
  bySymbol: Map<ts.Symbol, ContractSymbol>,
): void {
  const target = unwrapAlias(exp, checker);
  const decl = target.declarations?.[0] ?? exp.declarations?.[0];
  if (!decl || packageOfDecl(decl, root, dirs) !== pkg) return;
  const type = checker.getDeclaredTypeOfSymbol(target);
  bySymbol.set(target, { pkg, name: exp.name, key: `${pkg}::${exp.name}`, type, ...computeTypeInfo(checker, type) });
}

function indexPublicExports(
  program: ts.Program,
  checker: ts.TypeChecker,
  root: string,
  dirs: ReadonlyMap<string, string>,
): Map<ts.Symbol, ContractSymbol> {
  const bySymbol = new Map<ts.Symbol, ContractSymbol>();
  for (const [prefix, pkg] of dirs) {
    const sf = program.getSourceFile(path.resolve(root, `${prefix}src/index.ts`));
    const modSym = sf ? checker.getSymbolAtLocation(sf) : undefined;
    if (!modSym) continue;
    for (const exp of checker.getExportsOfModule(modSym)) addExport(exp, pkg, root, dirs, checker, bySymbol);
  }
  return bySymbol;
}

function collectSdkComponentDecls(bySymbol: ReadonlyMap<ts.Symbol, ContractSymbol>, checker: ts.TypeChecker) {
  const decls = new Set<ts.Declaration>();
  for (const cs of bySymbol.values()) {
    if (cs.key !== "@madarch/contract-ui::UiComponentContext") continue;
    const prop = checker.getPropertyOfType(cs.type, "component");
    for (const d of prop?.declarations ?? []) decls.add(d);
  }
  return decls;
}

function compilerOptions(root: string): ts.CompilerOptions {
  const base = loadTsOptions(root);
  return {
    ...base,
    moduleResolution: base.moduleResolution ?? ts.ModuleResolutionKind.Bundler,
    jsx: base.jsx ?? ts.JsxEmit.ReactJSX,
    allowImportingTsExtensions: true,
    noEmit: true,
    skipLibCheck: true,
  };
}

function indexPlugins(
  program: ts.Program,
  checker: ts.TypeChecker,
  root: string,
  pluginFiles: readonly string[],
  resolve: (sym: ts.Symbol | undefined) => ContractSymbol | undefined,
): { themePkgs: Set<string>; components: Map<string, readonly ContractSymbol[]> } {
  const themePkgs = new Set<string>();
  const components = new Map<string, readonly ContractSymbol[]>();
  const ctx = { program, checker, root, resolve, components, resolveUrl: resolveUrlEntry };
  for (const rel of pluginFiles.filter((f) => /^plugins\/[^/]+\/[^/]+\/src\/index\.ts$/.test(f))) {
    const sf = program.getSourceFile(path.resolve(root, rel));
    if (!sf) continue;
    const role = scanPluginIndex(sf, rel, ctx);
    if (role.hasTheme && !role.hasOther) themePkgs.add(rel.split("/").slice(0, 3).join("/"));
  }
  return { themePkgs, components };
}

export function loadSdkProgram(root: string): SdkProgram {
  const { dirs, entries } = discoverContracts(root);
  const pluginFiles = walkFiles(root, CODE_EXTS).filter((f) => PLUGIN_FILE_RE.test(f));
  const rootNames = [...new Set([...entries, ...pluginFiles.map((f) => path.resolve(root, f))])];
  const program = ts.createProgram(rootNames, compilerOptions(root));
  const checker = program.getTypeChecker();
  const bySymbol = indexPublicExports(program, checker, root, dirs);
  const resolveContractSymbol = (sym: ts.Symbol | undefined) =>
    sym ? bySymbol.get(unwrapAlias(sym, checker)) : undefined;
  const { themePkgs, components } = indexPlugins(program, checker, root, pluginFiles, resolveContractSymbol);
  const sdkDecls = collectSdkComponentDecls(bySymbol, checker);
  return {
    root,
    program,
    checker,
    pluginFiles,
    contractPkgs: new Set(dirs.values()),
    themePkgs,
    resolveContractSymbol,
    resolveComponent: (id) => components.get(id) ?? [],
    isSdkComponentCall: (node) => isSdkCall(node, checker, sdkDecls),
    typeInfo: (type) => computeTypeInfo(checker, type),
  };
}
