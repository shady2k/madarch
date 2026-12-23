import ts from "typescript";
import { checkUiFilesystem } from "./ui-filesystem-boundary.ts";
import { isProductPath, packageDirOf, resolveTargetDir } from "./policy.ts";
import { add, CODE_EXTS, lineOf, loadTsOptions, parseTs, resolveSpec, walkFiles } from "./scan.ts";
import type { Violation } from "./scan.ts";

const PRIMITIVES = "packages/ui-primitives";
const UI_PLUGIN = "plugins/ui/";

function moduleSpecifier(node: ts.Node): ts.Node | undefined {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return node.moduleSpecifier;
  if (ts.isExternalModuleReference(node)) return node.expression;
  if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) return node.argument.literal;
  return ts.isCallExpression(node) ? callSpecifier(node) : undefined;
}

function callSpecifier(node: ts.CallExpression): ts.Expression | undefined {
  const callee = node.expression;
  const isImport = callee.kind === ts.SyntaxKind.ImportKeyword;
  const isRequire = ts.isIdentifier(callee) && callee.text === "require";
  return isImport || isRequire ? node.arguments[0] : undefined;
}

function isForbidden(source: string | null, target: string | null): boolean {
  if (target === PRIMITIVES) return source !== PRIMITIVES;
  return Boolean(source?.startsWith(UI_PLUGIN) && target?.startsWith(UI_PLUGIN) && source !== target);
}

function scanImports(root: string, file: string, options: ts.CompilerOptions, out: Violation[]): void {
  const sf = parseTs(root, file);
  const source = packageDirOf(file);
  const visit = (node: ts.Node): void => {
    const spec = moduleSpecifier(node);
    if (spec && ts.isStringLiteralLike(spec)) {
      const resolved = resolveSpec(root, file, spec.text, options);
      const target = resolveTargetDir(file, spec.text, resolved);
      if (isForbidden(source, target) || (resolved && isForbidden(source, packageDirOf(resolved)))) {
        add(
          out,
          "ui-arch/import-boundary",
          file,
          lineOf(sf, spec.getStart(sf)),
          `${spec.text} is forbidden here; use a UI plugin through @madarch/contract-ui`,
        );
        return;
      }
    }
    checkUiFilesystem(sf, node, spec, out);
    if (file.startsWith("plugins/interface/web/src/")) scanGeneratedLiteral(sf, node, out);
    ts.forEachChild(node, visit);
  };
  visit(sf);
}

export function runUiImportBoundary(root: string): Violation[] {
  const out: Violation[] = [];
  const options = loadTsOptions(root);
  for (const file of walkFiles(root, CODE_EXTS).filter(isProductPath)) scanImports(root, file, options, out);
  return out;
}

function generatedSource(node: ts.Node): string | undefined {
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isTemplateExpression(node)) {
    return (
      node.head.text +
      node.templateSpans
        .map(({ expression, literal }) => {
          const value = ts.isStringLiteralLike(expression) ? expression.text : "__generated_value__";
          return value + literal.text;
        })
        .join("")
    );
  }
  return undefined;
}

function scanGeneratedLiteral(owner: ts.SourceFile, literal: ts.Node, out: Violation[]): void {
  const raw = generatedSource(literal);
  const source =
    owner.fileName === "plugins/interface/web/src/theme-assets.ts" ? raw?.replace(/^@import "tailwindcss";?/, "") : raw;
  if (!source || !/\b(?:import|export|require)\b/.test(source)) return;
  // The shim's module comes from the same platform path used in its import map.
  if (isPlatformShim(owner, literal)) return;
  const sf = ts.createSourceFile(owner.fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const visit = (node: ts.Node): void => {
    const spec = moduleSpecifier(node);
    if (spec && !allowedGeneratedImport(node, spec, sf)) {
      add(
        out,
        "ui-arch/generated-import-boundary",
        owner.fileName,
        lineOf(owner, literal.getStart(owner)) + lineOf(sf, spec.getStart(sf)) - 1,
        `${spec.getText(sf)} is not an approved workspace loader import`,
      );
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
}

function isPlatformShim(owner: ts.SourceFile, literal: ts.Node): boolean {
  return (
    owner.fileName === "plugins/interface/web/src/platform-assets.ts" &&
    ts.isTemplateExpression(literal) &&
    literal.head.text === "import { __modules } from " &&
    literal.templateSpans.length === 1 &&
    literal.templateSpans[0]?.expression.getText(owner) === "JSON.stringify(PLATFORM_RUNTIME_PATH)" &&
    literal.templateSpans[0].literal.text === ";"
  );
}

function allowedGeneratedImport(node: ts.Node, spec: ts.Node, sf: ts.SourceFile): boolean {
  if (ts.isImportDeclaration(node) && ts.isStringLiteralLike(spec))
    return ["/web.js", "@madarch/contract-localization"].includes(spec.text);
  return (
    sf.fileName === "plugins/interface/web/src/workspace-loader.ts" &&
    ts.isCallExpression(node) &&
    node.expression.kind === ts.SyntaxKind.ImportKeyword &&
    ["item.url", "item.runtimeUrl", "url + suffix"].includes(spec.getText(sf))
  );
}
