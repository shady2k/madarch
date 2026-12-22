import ts from "typescript";
import * as S from "./scan.ts";
import { BUN_IO, bunAllowed, fsAllowed } from "./file-io-allowlist.ts";
import {
  boundKey,
  bunMethod,
  collectAliases,
  keyOf,
  moduleSpec,
  refOf,
  unwrap,
  type Aliases,
  type Ref,
} from "./file-io-syntax.ts";

const RULE = "G1/direct-file-io";
const SKIP_RE = /^(tests|gates|tools|test-support)\//;
const SKIP_FILES = new Set(["eslint.config.js"]);
const NODE_FS_RE = /^(?:node:)?fs(?:\/.*)?$/;
const BUN_MODULE_RE = /^bun(?::.*)?$/;
function patternKeys(pattern: ts.Node): readonly string[] {
  if (ts.isObjectBindingPattern(pattern)) return pattern.elements.map(boundKey);
  if (!ts.isObjectLiteralExpression(pattern)) return [];
  return pattern.properties.flatMap((prop) => {
    if (ts.isShorthandPropertyAssignment(prop)) return [prop.name.text];
    if (ts.isPropertyAssignment(prop)) return [keyOf(prop.name)];
    return [];
  });
}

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

function checkDestructure(
  node: ts.Node,
  file: string,
  source: ts.SourceFile,
  aliases: Aliases,
  out: S.Violation[],
): void {
  const pair = destructurePair(node);
  if (!pair || refOf(pair[1], aliases) !== "Bun") return;
  for (const method of patternKeys(pair[0])) {
    if (BUN_IO.has(method) && !bunAllowed(file, method))
      S.add(out, RULE, file, S.lineOf(source, node.getStart(source)), method);
  }
}

function reportSpec(
  spec: string | undefined,
  file: string,
  source: ts.SourceFile,
  node: ts.Node,
  out: S.Violation[],
): void {
  if (!spec) return;
  const line = S.lineOf(source, node.getStart(source));
  if (NODE_FS_RE.test(spec) && !fsAllowed(file)) S.add(out, RULE, file, line, spec);
  else if (BUN_MODULE_RE.test(spec)) S.add(out, RULE, file, line, spec);
}

function reportBun(node: ts.Node, file: string, source: ts.SourceFile, aliases: Aliases, out: S.Violation[]): void {
  const method = bunMethod(node, aliases);
  if (!method || !BUN_IO.has(method) || bunAllowed(file, method)) return;
  S.add(out, RULE, file, S.lineOf(source, node.getStart(source)), method);
}

function checkNode(node: ts.Node, file: string, source: ts.SourceFile, aliases: Aliases, out: S.Violation[]): void {
  reportSpec(moduleSpec(node, aliases), file, source, node, out);
  reportBun(node, file, source, aliases, out);
  checkDestructure(node, file, source, aliases, out);
}

export function checkFileIo(root: string, files: readonly string[] = S.walkFiles(root, S.TS_EXTS)): S.Violation[] {
  const out: S.Violation[] = [];
  for (const file of files) {
    if (SKIP_RE.test(file) || SKIP_FILES.has(file)) continue;
    const source = S.parseTs(root, file);
    const aliases = new Map<string, Ref>();
    collectAliases(source, aliases);
    const visit = (node: ts.Node): void => {
      checkNode(node, file, source, aliases, out);
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return out;
}
