import ts from "typescript";
import { objectProperty } from "./ui-static-values.ts";

export function propExpr(node: ts.ObjectLiteralExpression, name: string): ts.Expression | undefined {
  const assigned = objectProperty(node, name);
  if (assigned) return assigned;
  const shorthand = node.properties.find(
    (item): item is ts.ShorthandPropertyAssignment => ts.isShorthandPropertyAssignment(item) && item.name.text === name,
  );
  return shorthand?.name;
}

export function unwrapExpr(expr: ts.Expression): ts.Expression {
  if (ts.isParenthesizedExpression(expr) || ts.isAsExpression(expr) || ts.isSatisfiesExpression(expr)) {
    return unwrapExpr(expr.expression);
  }
  return expr;
}

export function resolveConstDecl(node: ts.Identifier, checker: ts.TypeChecker): ts.VariableDeclaration | undefined {
  const raw = checker.getSymbolAtLocation(node)?.valueDeclaration;
  const decl =
    raw && ts.isShorthandPropertyAssignment(raw)
      ? checker.getShorthandAssignmentValueSymbol(raw)?.valueDeclaration
      : raw;
  if (!decl || !ts.isVariableDeclaration(decl) || !(decl.parent.flags & ts.NodeFlags.Const)) return undefined;
  return decl;
}

function cartesian(left: readonly string[], right: readonly string[]): string[] {
  return left.flatMap((a) => right.map((b) => `${a}${b}`));
}

function resolveIdent(node: ts.Identifier, checker: ts.TypeChecker, active: Set<ts.Node>): string[] | null {
  const decl = resolveConstDecl(node, checker);
  return decl?.initializer ? resolveComponentIds(decl.initializer, checker, active) : null;
}

function resolveTemplate(node: ts.TemplateExpression, checker: ts.TypeChecker, active: Set<ts.Node>): string[] | null {
  let acc = [node.head.text];
  for (const span of node.templateSpans) {
    const part = resolveComponentIds(span.expression, checker, active);
    if (!part?.length) return null;
    acc = cartesian(cartesian(acc, part), [span.literal.text]);
  }
  return acc;
}

function resolveConditional(
  node: ts.ConditionalExpression,
  checker: ts.TypeChecker,
  active: Set<ts.Node>,
): string[] | null {
  const a = resolveComponentIds(node.whenTrue, checker, active);
  const b = resolveComponentIds(node.whenFalse, checker, active);
  return a && b ? [...a, ...b] : null;
}

function resolveNode(node: ts.Expression, checker: ts.TypeChecker, active: Set<ts.Node>): string[] | null {
  if (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)) return [node.text];
  if (ts.isIdentifier(node)) return resolveIdent(node, checker, active);
  if (ts.isTemplateExpression(node)) return resolveTemplate(node, checker, active);
  if (ts.isConditionalExpression(node)) return resolveConditional(node, checker, active);
  return null;
}

export function resolveComponentIds(
  raw: ts.Expression | undefined,
  checker: ts.TypeChecker,
  active = new Set<ts.Node>(),
): string[] | null {
  if (!raw) return null;
  const node = unwrapExpr(raw);
  if (active.has(node)) return null;
  active.add(node);
  try {
    return resolveNode(node, checker, active);
  } finally {
    active.delete(node);
  }
}
