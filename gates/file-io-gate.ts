import ts from "typescript";
import * as S from "./scan.ts";

const RULE = "G1/direct-file-io";
const SKIP_RE = /^(tests|gates|tools|test-support)\//;
const SKIP_FILES = new Set(["eslint.config.js"]);
const NODE_FS_RE = /^(?:node:)?fs(?:\/.*)?$/;
const BUN_IO = new Set(["file", "write", "spawn", "spawnSync", "build", "serve"]);

const NODE_FS_OWNERS = [
  "plugins/storage/workspace/",
  "plugins/storage/marketplace/",
  "plugins/interface/web/",
  "plugins/renderer/archify/",
  "plugins/source/worktree/",
  "apps/madarch/src/cli-profile.ts",
  "apps/madarch/src/telemetry.ts",
];

const BUN_OWNERS: Readonly<Record<string, readonly string[]>> = {
  file: [
    "plugins/ui/theme-default/src/index.ts",
    "plugins/interface/web/",
    "apps/madarch/src/cli-profile.ts",
    "apps/madarch/src/web-input-stamp.ts",
    "plugins/storage/workspace/",
    "plugins/storage/marketplace/",
  ],
  write: ["plugins/interface/web/", "plugins/storage/workspace/", "plugins/storage/marketplace/"],
  spawn: [],
  spawnSync: ["apps/madarch/src/build-info-macro.ts", "apps/madarch/src/ui-bundle-macro.ts"],
  build: ["plugins/interface/web/"],
  serve: ["plugins/interface/web/"],
};

function inOwners(file: string, owners: readonly string[]): boolean {
  return owners.some((owner) => (owner.endsWith("/") ? file.startsWith(owner) : file === owner));
}

function bunAllowed(file: string, method: string): boolean {
  return inOwners(file, Object.hasOwn(BUN_OWNERS, method) ? (BUN_OWNERS[method] ?? []) : []);
}

function isBun(expr: ts.Expression): boolean {
  if (ts.isIdentifier(expr)) return expr.text === "Bun";
  return (
    ts.isPropertyAccessExpression(expr) &&
    expr.name.text === "Bun" &&
    ts.isIdentifier(expr.expression) &&
    expr.expression.text === "globalThis"
  );
}

function bunMethod(node: ts.Node): string | undefined {
  if (ts.isPropertyAccessExpression(node) && isBun(node.expression)) return node.name.text;
  if (!ts.isElementAccessExpression(node) || !isBun(node.expression)) return undefined;
  const arg = node.argumentExpression;
  return ts.isStringLiteralLike(arg) ? arg.text : undefined;
}

function moduleSpec(node: ts.Node): string | undefined {
  if (!ts.isImportDeclaration(node) && !ts.isExportDeclaration(node)) return undefined;
  return node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier) ? node.moduleSpecifier.text : undefined;
}

function callModuleSpec(node: ts.Node): string | undefined {
  if (!ts.isCallExpression(node) || node.arguments.length !== 1) return undefined;
  const [only] = node.arguments;
  if (!only || !ts.isStringLiteralLike(only)) return undefined;
  if (node.expression.kind === ts.SyntaxKind.ImportKeyword) return only.text;
  if (ts.isIdentifier(node.expression) && node.expression.text === "require") return only.text;
  return undefined;
}

function bindingName(el: ts.BindingElement): string {
  if (el.propertyName) {
    if (ts.isIdentifier(el.propertyName) || ts.isStringLiteralLike(el.propertyName)) return el.propertyName.text;
    return "";
  }
  return ts.isIdentifier(el.name) ? el.name.text : "";
}

function checkDestructure(node: ts.Node, file: string, source: ts.SourceFile, out: S.Violation[]): void {
  if (!ts.isVariableDeclaration(node) || !ts.isObjectBindingPattern(node.name) || !node.initializer) return;
  if (!isBun(node.initializer)) return;
  for (const el of node.name.elements) {
    const method = bindingName(el);
    if (BUN_IO.has(method) && !bunAllowed(file, method))
      S.add(out, RULE, file, S.lineOf(source, node.getStart(source)), method);
  }
}

export function checkFileIo(root: string, files: readonly string[] = S.walkFiles(root, S.TS_EXTS)): S.Violation[] {
  const out: S.Violation[] = [];
  for (const file of files) {
    if (SKIP_RE.test(file) || SKIP_FILES.has(file)) continue;
    const source = S.parseTs(root, file);
    const visit = (node: ts.Node): void => {
      const spec = moduleSpec(node) ?? callModuleSpec(node);
      if (spec && NODE_FS_RE.test(spec) && !inOwners(file, NODE_FS_OWNERS))
        S.add(out, RULE, file, S.lineOf(source, node.getStart(source)), spec);
      const method = bunMethod(node);
      if (method && BUN_IO.has(method) && !bunAllowed(file, method))
        S.add(out, RULE, file, S.lineOf(source, node.getStart(source)), method);
      checkDestructure(node, file, source, out);
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return out;
}
