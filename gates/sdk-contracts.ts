import path from "node:path";
import ts from "typescript";
import { loadTsOptions, walkFiles } from "./scan.ts";
import {
  isSdkCall,
  isUiPluginCall,
  scanPluginIndex,
  type ComponentContract,
  type ContractSymbol,
  type TypeInfo,
} from "./sdk-symbols.ts";
import { computeSpreadBranches, computeTypeInfo, discoverContracts, normRel } from "./sdk-type-info.ts";
export type { ComponentContract, ContractSymbol, TypeInfo };

export interface SdkProgram {
  readonly root: string;
  readonly program: ts.Program;
  readonly checker: ts.TypeChecker;
  readonly pluginFiles: readonly string[];
  readonly contractPkgs: ReadonlySet<string>;
  readonly themePkgs: ReadonlySet<string>;
  readonly resolveContractSymbol: (sym: ts.Symbol | undefined) => ContractSymbol | undefined;
  readonly resolveComponent: (id: string) => ComponentContract | undefined;
  readonly isSdkComponentCall: (node: ts.CallExpression) => boolean;
  readonly typeInfo: (type: ts.Type) => TypeInfo;
  readonly spreadBranches: (type: ts.Type) => TypeInfo[];
}

const PLUGIN_FILE_RE = /^plugins\/[^/]+\/[^/]+\//;
const INDEX_RE = /^plugins\/[^/]+\/[^/]+\/src\/index\.ts$/;
const CODE_EXTS = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".cjs", ".mjs"]);

const unwrapAlias = (sym: ts.Symbol, checker: ts.TypeChecker): ts.Symbol =>
  sym.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(sym) : sym;

function packageOfDecl(decl: ts.Declaration, root: string, dirs: ReadonlyMap<string, string>): string | undefined {
  const rel = normRel(root, decl.getSourceFile().fileName);
  for (const [prefix, pkg] of dirs) if (rel.startsWith(prefix)) return pkg;
  return undefined;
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

const addAll = (target: Set<ts.Declaration>, decls: readonly ts.Declaration[] | undefined): void => {
  for (const d of decls ?? []) target.add(d);
};

function collectSdkDecls(bySymbol: ReadonlyMap<ts.Symbol, ContractSymbol>, checker: ts.TypeChecker) {
  const [componentDecls, uiPluginDecls] = [new Set<ts.Declaration>(), new Set<ts.Declaration>()];
  for (const [sym, cs] of bySymbol) {
    if (cs.key === "@madarch/contract-ui::UiComponentContext") {
      addAll(componentDecls, checker.getPropertyOfType(cs.type, "component")?.declarations);
    } else if (cs.key === "@madarch/contract-ui::uiPlugin") {
      addAll(uiPluginDecls, sym.declarations);
    }
  }
  return { componentDecls, uiPluginDecls };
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
  uiPluginDecls: ReadonlySet<ts.Declaration>,
): { themePkgs: Set<string>; components: Map<string, ComponentContract> } {
  const [themePkgs, components] = [new Set<string>(), new Map<string, ComponentContract>()];
  const ctx = {
    program,
    checker,
    root,
    resolve,
    typeInfo: (type: ts.Type) => computeTypeInfo(checker, type),
    components,
    isUiPluginCall: (call: ts.CallExpression) => isUiPluginCall(call, checker, uiPluginDecls),
  };
  for (const rel of pluginFiles.filter((f) => INDEX_RE.test(f))) {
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
  const { componentDecls, uiPluginDecls } = collectSdkDecls(bySymbol, checker);
  const { themePkgs, components } = indexPlugins(
    program,
    checker,
    root,
    pluginFiles,
    resolveContractSymbol,
    uiPluginDecls,
  );
  return {
    root,
    program,
    checker,
    pluginFiles,
    contractPkgs: new Set(dirs.values()),
    themePkgs,
    resolveContractSymbol,
    resolveComponent: (id) => components.get(id),
    isSdkComponentCall: (node) => isSdkCall(node, checker, componentDecls),
    typeInfo: (type) => computeTypeInfo(checker, type),
    spreadBranches: (type) => computeSpreadBranches(checker, type),
  };
}
