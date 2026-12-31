import ts from "typescript";
import { add, lineOf, parseTs, TS_EXTS, walkFiles, type Violation } from "./scan.ts";

const METHODS = new Set(["toLocaleString", "toLocaleDateString", "toLocaleTimeString"]);
const PRODUCT = /^(?:plugins|packages|apps)\//;

function unwrap(node: ts.Expression): ts.Expression {
  if (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isNonNullExpression(node)
  )
    return unwrap(node.expression);
  return node;
}

function isImplicitLocale(arg: ts.Expression | undefined): boolean {
  if (!arg) return true;
  const expr = unwrap(arg);
  if (expr.kind === ts.SyntaxKind.NullKeyword || ts.isVoidExpression(expr)) return true;
  return ts.isIdentifier(expr) && expr.text === "undefined";
}

function checkSource(file: string, source: ts.SourceFile, out: Violation[]): void {
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      METHODS.has(node.expression.name.text) &&
      isImplicitLocale(node.arguments[0])
    )
      add(
        out,
        "i18n/implicit-locale-format",
        file,
        lineOf(source, node.getStart()),
        `Pass an explicit locale to ${node.expression.name.text} (use localization()?.language())`,
      );
    ts.forEachChild(node, visit);
  };
  visit(source);
}

export function runUiLocaleFormat(root: string): Violation[] {
  const out: Violation[] = [];
  for (const file of walkFiles(root, TS_EXTS)) {
    if (!PRODUCT.test(file)) continue;
    checkSource(file, parseTs(root, file), out);
  }
  return out;
}
