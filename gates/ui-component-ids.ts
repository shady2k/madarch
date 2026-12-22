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

function cartesian(left: readonly string[], right: readonly string[]): string[] {
  return left.flatMap((a) => right.map((b) => `${a}${b}`));
}

function unwrap(expr: ts.Expression): ts.Expression {
  if (ts.isParenthesizedExpression(expr) || ts.isAsExpression(expr) || ts.isSatisfiesExpression(expr)) {
    return unwrap(expr.expression);
  }
  return expr;
}

function resolveCallArgs(param: ts.ParameterDeclaration, checker: ts.TypeChecker, seen: Set<ts.Node>): string[] | null {
  const fn = param.parent;
  if (!ts.isFunctionDeclaration(fn) || !fn.name) return null;
  const index = fn.parameters.indexOf(param);
  const name = fn.name.text;
  const values: string[] = [];
  const visit = (node: ts.Node): boolean => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === name) {
      const arg = node.arguments[index];
      const resolved = arg ? resolveComponentIds(arg, checker, seen) : null;
      if (!resolved?.length) return false;
      values.push(...resolved);
    }
    return ts.forEachChild(node, (child) => (visit(child) ? undefined : true)) === undefined;
  };
  return visit(fn.getSourceFile()) && values.length > 0 ? values : null;
}

function valueDecl(node: ts.Identifier, checker: ts.TypeChecker): ts.Declaration | undefined {
  const decl = checker.getSymbolAtLocation(node)?.valueDeclaration;
  if (decl && ts.isShorthandPropertyAssignment(decl)) {
    return checker.getShorthandAssignmentValueSymbol(decl)?.valueDeclaration;
  }
  return decl;
}

function resolveIdent(node: ts.Identifier, checker: ts.TypeChecker, seen: Set<ts.Node>): string[] | null {
  const decl = valueDecl(node, checker);
  if (!decl) return null;
  if (ts.isParameter(decl)) return resolveCallArgs(decl, checker, seen);
  if (ts.isVariableDeclaration(decl) && decl.parent.flags & ts.NodeFlags.Const && decl.initializer) {
    return resolveComponentIds(decl.initializer, checker, seen);
  }
  return null;
}

function resolveTemplate(node: ts.TemplateExpression, checker: ts.TypeChecker, seen: Set<ts.Node>): string[] | null {
  let acc = [node.head.text];
  for (const span of node.templateSpans) {
    const part = resolveComponentIds(span.expression, checker, seen);
    if (!part?.length) return null;
    acc = cartesian(cartesian(acc, part), [span.literal.text]);
  }
  return acc;
}

function resolveConditional(
  node: ts.ConditionalExpression,
  checker: ts.TypeChecker,
  seen: Set<ts.Node>,
): string[] | null {
  const a = resolveComponentIds(node.whenTrue, checker, seen);
  const b = resolveComponentIds(node.whenFalse, checker, seen);
  return a && b ? [...a, ...b] : null;
}

function resolveNode(node: ts.Expression, checker: ts.TypeChecker, seen: Set<ts.Node>): string[] | null {
  if (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)) return [node.text];
  if (ts.isIdentifier(node)) return resolveIdent(node, checker, seen);
  if (ts.isTemplateExpression(node)) return resolveTemplate(node, checker, seen);
  if (ts.isConditionalExpression(node)) return resolveConditional(node, checker, seen);
  return null;
}

export function resolveComponentIds(
  raw: ts.Expression | undefined,
  checker: ts.TypeChecker,
  seen = new Set<ts.Node>(),
): string[] | null {
  if (!raw) return null;
  const node = unwrap(raw);
  if (seen.has(node)) return null;
  seen.add(node);
  return resolveNode(node, checker, seen);
}
