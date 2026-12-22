import ts from "typescript";
import { packageDirOf, resolveTargetDir } from "./policy.ts";
import { add, CODE_EXTS, lineOf, loadTsOptions, parseTs, resolveSpec, walkFiles, type Violation } from "./scan.ts";
import { loadContractCatalog } from "./sdk-contracts.ts";
import { checkSdkContracts } from "./sdk-contract-rules.ts";
import { checkPluginCssFile, checkSdkDom } from "./sdk-dom-rules.ts";

const PLUGIN_FILE_RE = /^plugins\/[^/]+\/[^/]+\//;
const UI_DOM_FILE_RE = /^plugins\/(?:view|nav|ui)\/(?!theme-)[^/]+\//;

function callSpec(node: ts.CallExpression): ts.Node | undefined {
  const callee = node.expression;
  const isDyn = callee.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(callee) && callee.text === "require");
  return isDyn ? node.arguments[0] : undefined;
}

function moduleSpec(node: ts.Node): ts.Node | undefined {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return node.moduleSpecifier;
  if (ts.isExternalModuleReference(node)) return node.expression;
  if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) return node.argument.literal;
  return ts.isCallExpression(node) ? callSpec(node) : undefined;
}

function isForbiddenTarget(source: string | null, target: string | null): boolean {
  if (!source?.startsWith("plugins/") || !target) return false;
  if (target === "packages/kernel" || target.startsWith("apps/")) return true;
  return target.startsWith("plugins/") && target !== source;
}

function checkCrossPluginImports(
  root: string,
  file: string,
  sf: ts.SourceFile,
  options: ts.CompilerOptions,
  out: Violation[],
): void {
  const source = packageDirOf(file);
  const visit = (node: ts.Node): void => {
    const spec = moduleSpec(node);
    if (spec && ts.isStringLiteralLike(spec)) {
      const resolved = resolveSpec(root, file, spec.text, options);
      const target = resolveTargetDir(file, spec.text, resolved);
      if (isForbiddenTarget(source, target) || (resolved && isForbiddenTarget(source, packageDirOf(resolved)))) {
        add(
          out,
          "sdk/no-cross-plugin-import",
          file,
          lineOf(sf, spec.getStart(sf)),
          `${spec.text} crosses plugin boundary; use @madarch/plugin-api or a contract package`,
        );
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
}

export function runSdkBoundary(root: string): Violation[] {
  const out: Violation[] = [];
  const options = loadTsOptions(root);
  const catalog = loadContractCatalog(root);
  for (const file of walkFiles(root, CODE_EXTS).filter((f) => PLUGIN_FILE_RE.test(f))) {
    const sf = parseTs(root, file);
    checkCrossPluginImports(root, file, sf, options, out);
    checkSdkContracts(sf, file, catalog, out);
    if (UI_DOM_FILE_RE.test(file)) checkSdkDom(sf, file, out);
  }
  for (const file of walkFiles(root, new Set([".css"])).filter((f) => UI_DOM_FILE_RE.test(f))) {
    checkPluginCssFile(root, file, out);
  }
  return out;
}
