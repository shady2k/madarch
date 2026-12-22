import ts from "typescript";
import { workspaceLoaderScript } from "../plugins/interface/web/src/workspace-loader.ts";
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
    ts.forEachChild(node, visit);
  };
  visit(sf);
}

export function runUiImportBoundary(root: string): Violation[] {
  const out: Violation[] = [];
  const options = loadTsOptions(root);
  for (const file of walkFiles(root, CODE_EXTS).filter(isProductPath)) scanImports(root, file, options, out);
  out.push(...checkGeneratedWorkspaceImports(workspaceLoaderScript([], "ui.shell", true, "abcdef0")));
  out.push(...checkGeneratedWorkspaceImports(workspaceLoaderScript([])));
  return out;
}

export function checkGeneratedWorkspaceImports(source: string): Violation[] {
  const file = "plugins/interface/web/src/workspace-loader.ts";
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const out: Violation[] = [];
  const visit = (node: ts.Node): void => {
    const spec = moduleSpecifier(node);
    if (spec) {
      const dynamic = ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword;
      const allowed =
        ts.isImportDeclaration(node) && ts.isStringLiteralLike(spec)
          ? ["/web.js", "@madarch/contract-localization"].includes(spec.text)
          : dynamic && ["item.url", "url + suffix"].includes(spec.getText(sf));
      if (!allowed) {
        add(
          out,
          "ui-arch/generated-import-boundary",
          file,
          lineOf(sf, spec.getStart(sf)),
          `${spec.getText(sf)} is not an approved workspace loader import`,
        );
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}
