import ts from "typescript";
import { staticStrings } from "./ui-static-values.ts";

export interface ExprBinding {
  readonly expr: ts.Expression;
  readonly env: ExprEnv;
}

export type ExprEnv = ReadonlyMap<ts.Symbol, ExprBinding>;

export const EMPTY_ENV: ExprEnv = new Map();

export function valueSymbol(expr: ts.Identifier, checker: ts.TypeChecker): ts.Symbol | undefined {
  return ts.isShorthandPropertyAssignment(expr.parent) && expr.parent.name === expr
    ? checker.getShorthandAssignmentValueSymbol(expr.parent)
    : checker.getSymbolAtLocation(expr);
}

export function constInit(sym: ts.Symbol | undefined): ts.Expression | undefined {
  const decl = sym?.valueDeclaration;
  if (!decl || !ts.isVariableDeclaration(decl) || !ts.isVariableDeclarationList(decl.parent)) return undefined;
  return decl.parent.flags & ts.NodeFlags.Const ? decl.initializer : undefined;
}

export function unwrapValueExpr(expr: ts.Expression): ts.Expression {
  const wrapped =
    ts.isParenthesizedExpression(expr) ||
    ts.isAsExpression(expr) ||
    ts.isSatisfiesExpression(expr) ||
    ts.isNonNullExpression(expr) ||
    ts.isSpreadElement(expr);
  return wrapped ? unwrapValueExpr(expr.expression) : expr;
}

function templateStrings(expr: ts.TemplateExpression, checker: ts.TypeChecker, env: ExprEnv, seen: Set<ts.Node>) {
  let acc = [expr.head.text];
  for (const span of expr.templateSpans) {
    const parts = resolveWithEnv(span.expression, checker, env, seen);
    if (parts.length === 0) return [];
    acc = acc.flatMap((prefix) => parts.map((part) => `${prefix}${part}${span.literal.text}`));
  }
  return acc;
}

function resolveIdStrings(expr: ts.Identifier, checker: ts.TypeChecker, env: ExprEnv, seen: Set<ts.Node>): string[] {
  const sym = valueSymbol(expr, checker);
  const bound = sym ? env.get(sym) : undefined;
  if (bound) return resolveWithEnv(bound.expr, checker, bound.env, seen);
  const init = constInit(sym);
  return init ? resolveWithEnv(init, checker, env, seen) : [];
}

function resolveCompound(expr: ts.Expression, checker: ts.TypeChecker, env: ExprEnv, seen: Set<ts.Node>): string[] {
  if (ts.isTemplateExpression(expr)) return templateStrings(expr, checker, env, seen);
  if (ts.isIdentifier(expr)) return resolveIdStrings(expr, checker, env, seen);
  if (ts.isConditionalExpression(expr)) {
    return [
      ...resolveWithEnv(expr.whenTrue, checker, env, seen),
      ...resolveWithEnv(expr.whenFalse, checker, env, seen),
    ];
  }
  if (ts.isArrayLiteralExpression(expr)) return expr.elements.flatMap((el) => resolveWithEnv(el, checker, env, seen));
  return env.size === 0 ? staticStrings(expr, checker) : [];
}

function resolveWithEnv(
  raw: ts.Expression | undefined,
  checker: ts.TypeChecker,
  env: ExprEnv,
  seen = new Set<ts.Node>(),
): string[] {
  const expr = raw && !seen.has(raw) ? unwrapValueExpr(raw) : undefined;
  if (!expr || seen.has(expr)) return [];
  seen.add(expr);
  try {
    if (ts.isStringLiteralLike(expr) || ts.isTemplateLiteralToken(expr)) return [expr.text];
    return resolveCompound(expr, checker, env, seen);
  } finally {
    seen.delete(expr);
  }
}

export const resolveIds = (
  expr: ts.Expression | undefined,
  checker: ts.TypeChecker,
  bindings: ExprEnv = EMPTY_ENV,
): string[] => resolveWithEnv(expr, checker, bindings);
