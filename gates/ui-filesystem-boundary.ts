import path from "node:path";
import ts from "typescript";
import { add, lineOf, type Violation } from "./scan.ts";

const UI_SOURCE = /^plugins\/(interface\/web|ui\/[^/]+|view\/[^/]+|nav\/[^/]+)\/src\//;
const FILESYSTEM_MODULE = /^(?:node:)?(?:fs(?:\/promises)?|glob|bun|child_process)$/;
const BUN_SAFE = new Set(["build", "CryptoHasher", "serve"]);
const LOCALE = "plugins/interface/web/src/locale-overlay.ts";
const THEME = /^plugins\/ui\/theme-[^/]+\/src\//;

function isBunReference(node: ts.Node): node is ts.Identifier {
  if (!ts.isIdentifier(node) || node.text !== "Bun") return false;
  return !ts.isImportSpecifier(node.parent);
}

function bunMember(node: ts.Identifier): string | undefined {
  const parent = node.parent;
  if (ts.isPropertyAccessExpression(parent) && parent.expression === node) return parent.name.text;
  if (ts.isElementAccessExpression(parent) && parent.expression === node) {
    if (ts.isStringLiteralLike(parent.argumentExpression)) return parent.argumentExpression.text;
  }
  return undefined;
}

function isOwnedFileRead(sf: ts.SourceFile, node: ts.Node): boolean {
  if (!ts.isCallExpression(node.parent) || node.parent.expression !== node) return false;
  const arg = node.parent.arguments[0];
  if (!arg || !ts.isIdentifier(arg)) return false;
  if (sf.fileName === LOCALE) return arg.text === "file";
  if (!THEME.test(sf.fileName)) return false;
  return sf.statements.some((stmt) => {
    if (!ts.isImportDeclaration(stmt) || stmt.importClause?.name?.text !== arg.text) return false;
    const file = stmt.attributes?.elements.some(
      ({ name, value }) => name.text === "type" && ts.isStringLiteral(value) && value.text === "file",
    );
    return Boolean(
      file && ts.isStringLiteral(stmt.moduleSpecifier) && /^\.\/fonts\/[\w-]+\.woff2$/.test(stmt.moduleSpecifier.text),
    );
  });
}

function crossPluginResource(file: string, spec: string): boolean {
  if (!spec.startsWith(".")) return false;
  const target = path.posix.normalize(path.posix.join(path.posix.dirname(file), spec));
  const owner = file.split("/").slice(0, 3).join("/");
  return (target === "plugins" || target.startsWith("plugins/")) && !target.startsWith(`${owner}/`);
}

function forbiddenBun(sf: ts.SourceFile, node: ts.Node): boolean {
  if (!isBunReference(node)) return false;
  const member = bunMember(node);
  if (member === "file") return !isOwnedFileRead(sf, node.parent);
  return !member || !BUN_SAFE.has(member);
}

function forbiddenResource(file: string, spec: ts.Node | undefined): boolean {
  if (!spec || !ts.isStringLiteralLike(spec)) return false;
  return FILESYSTEM_MODULE.test(spec.text) || crossPluginResource(file, spec.text);
}

export function checkUiFilesystem(sf: ts.SourceFile, node: ts.Node, spec: ts.Node | undefined, out: Violation[]): void {
  const file = sf.fileName;
  if (!UI_SOURCE.test(file)) return;
  if (!forbiddenResource(file, spec) && !forbiddenBun(sf, node)) return;
  add(
    out,
    "ui-arch/filesystem-boundary",
    file,
    lineOf(sf, node.getStart(sf)),
    "Use published UI resources, not plugin files",
  );
}
