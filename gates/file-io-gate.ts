import ts from "typescript";
import * as S from "./scan.ts";
import { memberName, moduleSpec, patternKeys, refOf, unwrap } from "./file-io-syntax.ts";

const exact = (...files: string[]): ReadonlySet<string> => new Set(files);

const FS_OWNERS: ReadonlySet<string> = exact(
  "apps/madarch/src/cli-profile.ts",
  "apps/madarch/src/telemetry.ts",
  "plugins/renderer/archify/src/engine.ts",
  "plugins/renderer/archify/src/vendor.ts",
  "plugins/source/worktree/src/index.ts",
  "plugins/platform/marketplace/src/catalog.ts",
  "plugins/storage/marketplace/src/index.ts",
  "plugins/platform/workspace/src/file-state.ts",
  "plugins/storage/workspace/src/index.ts",
);

const BUN_SAFE = new Set(["main", "sleep", "semver", "CryptoHasher"]);
const BUN_OWNERS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  [
    "file",
    exact(
      "apps/madarch/src/cli-profile.ts",
      "apps/madarch/src/web-input-stamp.ts",
      "plugins/interface/web/src/locale-overlay.ts",
      "plugins/ui/theme-default/src/index.ts",
    ),
  ],
  ["write", exact()],
  ["spawn", exact()],
  ["spawnSync", exact("apps/madarch/src/build-info-macro.ts", "apps/madarch/src/ui-bundle-macro.ts")],
  [
    "build",
    exact(
      "plugins/interface/web/src/build-prebuilt.ts",
      "plugins/interface/web/src/bundle-store.ts",
      "plugins/interface/web/src/platform-assets.ts",
    ),
  ],
  ["serve", exact("plugins/interface/web/src/index.ts")],
]);

const bunAllowed = (file: string, method: string): boolean =>
  BUN_SAFE.has(method) || (BUN_OWNERS.get(method)?.has(file) ?? false);
const RULE = "G1/direct-file-io";
const SKIP_RE = /^(tests|gates|tools|test-support)\//;
const SKIP_FILES = new Set(["eslint.config.js"]);
const NODE_FS_RE = /^(?:node:)?fs(?:\/.*)?$/;
const BUN_MODULE_RE = /^bun(?::.*)?$/;
const GLOBAL_KEYS = new Set(["Bun", "process", "require", "getBuiltinModule"]);
const SENSITIVE_BINDINGS = new Set(["Bun", "process", "require", "getBuiltinModule"]);

function destructurePair(node: ts.Node): readonly [ts.Node, ts.Expression] | undefined {
  if (
    (ts.isVariableDeclaration(node) || ts.isParameter(node)) &&
    node.initializer &&
    ts.isObjectBindingPattern(node.name)
  )
    return [node.name, node.initializer];
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
    const left = unwrap(node.left);
    if (ts.isObjectLiteralExpression(left)) return [left, node.right];
  }
  return undefined;
}

function reportDestructure(node: ts.Node, file: string, source: ts.SourceFile, out: S.Violation[]): void {
  const pair = destructurePair(node);
  if (!pair) return;
  const ref = refOf(pair[1]);
  if (!ref) return;
  const keys = patternKeys(pair[0]);
  if (ref === "global" && !keys.some((key) => SENSITIVE_BINDINGS.has(key))) return;
  S.add(out, RULE, file, S.lineOf(source, node.getStart(source)), keys.join(",") || "destructure");
}

function assignmentAlias(node: ts.BinaryExpression): string | undefined {
  if (node.operatorToken.kind !== ts.SyntaxKind.EqualsToken) return undefined;
  if (!refOf(node.right)) return undefined;
  return "assignment alias";
}

function aliasName(node: ts.Node): string | undefined {
  if (ts.isBinaryExpression(node)) return assignmentAlias(node);
  if (!ts.isVariableDeclaration(node) && !ts.isParameter(node)) return undefined;
  if (!node.initializer || !ts.isIdentifier(node.name)) return undefined;
  if (!refOf(node.initializer)) return undefined;
  return `alias ${node.name.text}`;
}

function reportAlias(node: ts.Node, file: string, source: ts.SourceFile, out: S.Violation[]): void {
  const name = aliasName(node);
  if (name) S.add(out, RULE, file, S.lineOf(source, node.getStart(source)), name);
}

const BUN_OK_PARENTS = new Set([
  ts.SyntaxKind.ImportSpecifier,
  ts.SyntaxKind.ImportClause,
  ts.SyntaxKind.ExportSpecifier,
  ts.SyntaxKind.TypeReference,
  ts.SyntaxKind.ExpressionWithTypeArguments,
]);

function bunReferenceAllowed(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) return parent.expression === node;
  return BUN_OK_PARENTS.has(parent.kind);
}

function reportBunReference(node: ts.Node, file: string, source: ts.SourceFile, out: S.Violation[]): void {
  if (!ts.isIdentifier(node) || node.text !== "Bun") return;
  if (bunReferenceAllowed(node)) return;
  S.add(out, RULE, file, S.lineOf(source, node.getStart(source)), "Bun reference");
}

function reportBunAccess(node: ts.Node, file: string, source: ts.SourceFile, out: S.Violation[]): void {
  if (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) return;
  if (refOf(node.expression) !== "Bun") return;
  if (ts.isElementAccessExpression(node)) return;
  const line = S.lineOf(source, node.getStart(source));
  const method = memberName(node) ?? "";
  if (!bunAllowed(file, method)) S.add(out, RULE, file, line, method || "unresolved Bun method");
}

function reportGlobalAccess(node: ts.Node, file: string, source: ts.SourceFile, out: S.Violation[]): void {
  if (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) return;
  if (refOf(node.expression) !== "global") return;
  if (ts.isElementAccessExpression(node)) return;
  const line = S.lineOf(source, node.getStart(source));
  const member = memberName(node) ?? "";
  if (GLOBAL_KEYS.has(member)) S.add(out, RULE, file, line, member);
}

function reportComputedAccess(node: ts.Node, file: string, source: ts.SourceFile, out: S.Violation[]): void {
  if (!ts.isElementAccessExpression(node)) return;
  const base = refOf(node.expression);
  if (base === "Bun" || base === "process" || base === "global")
    S.add(out, RULE, file, S.lineOf(source, node.getStart(source)), `computed ${base} access`);
}

function reportLoaderCall(node: ts.Node, file: string, source: ts.SourceFile, out: S.Violation[]): void {
  if (ts.isIdentifier(node) && node.text === "getBuiltinModule")
    S.add(out, RULE, file, S.lineOf(source, node.getStart(source)), node.text);
  const spec = moduleSpec(node);
  if (spec && NODE_FS_RE.test(spec) && !FS_OWNERS.has(file))
    S.add(out, RULE, file, S.lineOf(source, node.getStart(source)), spec);
  else if (spec && BUN_MODULE_RE.test(spec)) S.add(out, RULE, file, S.lineOf(source, node.getStart(source)), spec);
}

function checkNode(node: ts.Node, file: string, source: ts.SourceFile, out: S.Violation[]): void {
  reportDestructure(node, file, source, out);
  reportAlias(node, file, source, out);
  reportBunReference(node, file, source, out);
  reportBunAccess(node, file, source, out);
  reportGlobalAccess(node, file, source, out);
  reportComputedAccess(node, file, source, out);
  reportLoaderCall(node, file, source, out);
}

export function checkFileIo(root: string, files: readonly string[] = S.walkFiles(root, S.TS_EXTS)): S.Violation[] {
  const out: S.Violation[] = [];
  for (const file of files) {
    if (SKIP_RE.test(file) || SKIP_FILES.has(file)) continue;
    const source = S.parseTs(root, file);
    const visit = (node: ts.Node): void => {
      checkNode(node, file, source, out);
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return out;
}
