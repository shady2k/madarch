import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { TS_EXTS, walkFiles, type Violation } from "./scan.ts";

const SKELETON_RE = /["']ui\.skeleton["']/;
const SPINNER_CLASS_RE = /\b(?:page-loading-spinner|page-loading-cold|animate-spin)\b/;
const PAGE_VARIANT_RE = /variant\s*=\s*(?:["']page["']|\{\s*["']page["']\s*\})|variant\s*:\s*["']page["']/;
const VISIBLE_LOADING_LITERAL_RE = /загрузка|(?<![A-Za-z])loading(?![A-Za-z])/i;
const HIDDEN_CLASS_RE = /\b(?:ui-visually-hidden|sr-only)\b/;

function isCheckedPluginFile(rel: string): boolean {
  const norm = rel.replaceAll("\\", "/");
  if (norm.startsWith("plugins/page/") || norm.startsWith("plugins/entity/")) return true;
  return norm.startsWith("plugins/ui/");
}

function lineOf(source: ts.SourceFile, pos: number): number {
  return source.getLineAndCharacterOfPosition(pos).line + 1;
}

const LOGICAL_OPS = new Set([
  ts.SyntaxKind.AmpersandAmpersandToken,
  ts.SyntaxKind.BarBarToken,
  ts.SyntaxKind.QuestionQuestionToken,
]);

function isDirectLoadingKeyCall(node: ts.Node): boolean {
  if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression) || node.expression.text !== "t") return false;
  const arg = node.arguments[0];
  return arg !== undefined && ts.isStringLiteralLike(arg) && /loading/i.test(arg.text);
}

function isLoadingExpr(node: ts.Node): boolean {
  if (ts.isParenthesizedExpression(node)) return isLoadingExpr(node.expression);
  if (ts.isConditionalExpression(node)) return isLoadingExpr(node.whenTrue) || isLoadingExpr(node.whenFalse);
  if (ts.isBinaryExpression(node) && LOGICAL_OPS.has(node.operatorToken.kind)) {
    return isLoadingExpr(node.left) || isLoadingExpr(node.right);
  }
  if (ts.isStringLiteralLike(node)) return VISIBLE_LOADING_LITERAL_RE.test(node.text);
  return isDirectLoadingKeyCall(node);
}

function hasHiddenClass(opening: ts.JsxOpeningLikeElement): boolean {
  return opening.attributes.properties.some(
    (attr) =>
      ts.isJsxAttribute(attr) &&
      attr.name.getText() === "className" &&
      attr.initializer !== undefined &&
      HIDDEN_CLASS_RE.test(attr.initializer.getText()),
  );
}

function isHiddenParent(parent: ts.Node): boolean {
  return ts.isJsxElement(parent) && hasHiddenClass(parent.openingElement);
}

function pushTextViolation(out: Violation[], rel: string, line: number, message: string): void {
  out.push({ rule: "ui-loading/no-visible-loading-text", file: rel, line, message });
}

function checkJsxText(node: ts.JsxText, source: ts.SourceFile, rel: string, out: Violation[]): void {
  const trimmed = node.text.trim();
  if (!trimmed || !VISIBLE_LOADING_LITERAL_RE.test(trimmed) || isHiddenParent(node.parent)) return;
  pushTextViolation(
    out,
    rel,
    lineOf(source, node.getStart(source)),
    `visible loading text "${trimmed}" is forbidden; use ui.page-loading variant="strip" or ui-visually-hidden`,
  );
}

function checkJsxExpr(node: ts.JsxExpression, source: ts.SourceFile, rel: string, out: Violation[]): void {
  if (!node.expression || !isLoadingExpr(node.expression) || !ts.isJsxElement(node.parent)) return;
  const tag = node.parent.openingElement.tagName.getText();
  if (tag === "PageLoading" || hasHiddenClass(node.parent.openingElement)) return;
  pushTextViolation(
    out,
    rel,
    lineOf(source, node.getStart(source)),
    `visible loading label inside <${tag}> is forbidden; use ui.page-loading variant="strip" or ui-visually-hidden`,
  );
}

function checkEmptyTitle(node: ts.PropertyAssignment, source: ts.SourceFile, rel: string, out: Violation[]): void {
  if (node.name.getText() !== "title" || !isLoadingExpr(node.initializer)) return;
  const grand = node.parent.parent;
  if (!ts.isPropertyAssignment(grand) || grand.name.getText() !== "empty") return;
  pushTextViolation(
    out,
    rel,
    lineOf(source, node.getStart(source)),
    'visible empty.title loading label is forbidden; use ui.page-loading variant="strip"',
  );
}

function checkJsxNode(node: ts.Node, source: ts.SourceFile, rel: string, out: Violation[]): void {
  if (ts.isJsxText(node)) checkJsxText(node, source, rel, out);
  else if (ts.isJsxExpression(node)) checkJsxExpr(node, source, rel, out);
  else if (ts.isPropertyAssignment(node)) checkEmptyTitle(node, source, rel, out);
}

const LINE_RULES: ReadonlyArray<readonly [RegExp, string, string]> = [
  [SKELETON_RE, "ui-loading/no-skeleton", 'ui.skeleton is forbidden; use ui.page-loading with variant="strip"'],
  [
    SPINNER_CLASS_RE,
    "ui-loading/no-spinner",
    'spinner/cold-page loading class is forbidden; use ui.page-loading with variant="strip"',
  ],
  [PAGE_VARIANT_RE, "ui-loading/no-spinner", 'variant="page" is forbidden; use ui.page-loading with variant="strip"'],
];

function scanLines(rel: string, content: string, out: Violation[]): void {
  const lines = content.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();
    if (trimmed.startsWith("//") || trimmed.startsWith("*")) continue;
    for (const [re, rule, message] of LINE_RULES) {
      if (re.test(line)) out.push({ rule, file: rel, line: i + 1, message });
    }
  }
}

export function scanLoadingSource(rel: string, content: string): Violation[] {
  const out: Violation[] = [];
  scanLines(rel, content, out);
  if (rel.endsWith(".tsx") || rel.endsWith(".ts")) {
    const kind = rel.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
    const source = ts.createSourceFile(rel, content, ts.ScriptTarget.Latest, true, kind);
    const visit = (node: ts.Node) => {
      checkJsxNode(node, source, rel, out);
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return out;
}

export function checkUiLoadingPolicy(root: string): Violation[] {
  const out: Violation[] = [];
  for (const abs of walkFiles(root, TS_EXTS)) {
    const rel = path.relative(root, abs).replaceAll("\\", "/");
    if (isCheckedPluginFile(rel)) out.push(...scanLoadingSource(rel, fs.readFileSync(abs, "utf8")));
  }
  return out;
}

if (process.argv[1]?.endsWith("ui-loading-policy.ts")) {
  const vs = checkUiLoadingPolicy(process.cwd());
  for (const v of vs) console.error(`[${v.rule}] ${v.file}:${String(v.line)} ${v.message}`);
  if (vs.length > 0) process.exit(1);
  console.log("ui-loading-policy passed with 0 errors");
}
