import ts from "typescript";
import { staticStrings } from "./ui-static-values.ts";

export function unwrapNode(node: ts.Node): ts.Node {
  if (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isTypeAssertionExpression(node)
  )
    return unwrapNode(node.expression);
  return node;
}

export function propertyName(name: ts.PropertyName | undefined): string | undefined {
  if (!name) return undefined;
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) return name.text;
  return undefined;
}

export function symbolDeclaration(node: ts.Node, checker: ts.TypeChecker): ts.Declaration | undefined {
  const symbol = checker.getSymbolAtLocation(node);
  if (!symbol) return undefined;
  const resolved = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  return resolved.valueDeclaration ?? resolved.declarations?.[0];
}

function returnStrings(fn: ts.FunctionLikeDeclaration, checker: ts.TypeChecker, seen: Set<ts.Node>): string[] {
  if (!fn.body) return [];
  if (!ts.isBlock(fn.body)) return resolveComponentStrings(fn.body, checker, seen);
  const values: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionLike(node) && node !== fn) return;
    if (ts.isReturnStatement(node) && node.expression)
      values.push(...resolveComponentStrings(node.expression, checker, seen));
    ts.forEachChild(node, visit);
  };
  visit(fn.body);
  return values;
}

function functionFromDeclaration(
  declaration: ts.Declaration | undefined,
  checker: ts.TypeChecker,
): ts.FunctionLikeDeclaration | undefined {
  if (!declaration) return undefined;
  if (ts.isFunctionDeclaration(declaration) || ts.isMethodDeclaration(declaration)) return declaration;
  if (ts.isVariableDeclaration(declaration) && declaration.initializer)
    return functionFor(declaration.initializer, checker);
  if (ts.isPropertyAssignment(declaration)) return functionFor(declaration.initializer, checker);
  return undefined;
}

export function functionFor(expr: ts.Expression, checker: ts.TypeChecker): ts.FunctionLikeDeclaration | undefined {
  const node = unwrapNode(expr);
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return node;
  if (!ts.isIdentifier(node) && !ts.isPropertyAccessExpression(node)) return undefined;
  return functionFromDeclaration(symbolDeclaration(node, checker), checker);
}

function objectPropertyStrings(
  expr: ts.Expression,
  key: string,
  checker: ts.TypeChecker,
  seen: Set<ts.Node>,
): string[] {
  const object = unwrapNode(expr);
  if (!ts.isObjectLiteralExpression(object)) return [];
  const property = object.properties.find(
    (item): item is ts.PropertyAssignment => ts.isPropertyAssignment(item) && propertyName(item.name) === key,
  );
  return property ? resolveComponentStrings(property.initializer, checker, seen) : [];
}

function propertyLookup(node: ts.PropertyAccessExpression, checker: ts.TypeChecker, seen: Set<ts.Node>): string[] {
  const declaration = symbolDeclaration(node.name, checker) ?? symbolDeclaration(node, checker);
  if (declaration && ts.isPropertyAssignment(declaration))
    return resolveComponentStrings(declaration.initializer, checker, seen);
  if (declaration && ts.isPropertyDeclaration(declaration) && declaration.initializer)
    return resolveComponentStrings(declaration.initializer, checker, seen);
  return objectPropertyStrings(node.expression, node.name.text, checker, seen);
}

function identifierStrings(node: ts.Identifier, checker: ts.TypeChecker, seen: Set<ts.Node>): string[] {
  const declaration = symbolDeclaration(node, checker);
  if (!declaration) return [];
  if (ts.isVariableDeclaration(declaration) && declaration.initializer)
    return resolveComponentStrings(declaration.initializer, checker, seen);
  if (ts.isPropertyAssignment(declaration)) return resolveComponentStrings(declaration.initializer, checker, seen);
  if (ts.isFunctionDeclaration(declaration)) return returnStrings(declaration, checker, seen);
  return [];
}

function elementAccessStrings(node: ts.ElementAccessExpression, checker: ts.TypeChecker, seen: Set<ts.Node>): string[] {
  if (!ts.isStringLiteralLike(node.argumentExpression)) return [];
  const key = node.argumentExpression.text;
  const object = unwrapNode(node.expression);
  if (!ts.isObjectLiteralExpression(object)) return [];
  const property = object.properties.find(
    (item): item is ts.PropertyAssignment => ts.isPropertyAssignment(item) && propertyName(item.name) === key,
  );
  return property ? resolveComponentStrings(property.initializer, checker, seen) : [];
}

function callStrings(node: ts.CallExpression, checker: ts.TypeChecker, seen: Set<ts.Node>): string[] {
  const fn = functionFor(node.expression, checker);
  return fn ? returnStrings(fn, checker, seen) : [];
}

function resolveIndirect(node: ts.Expression, checker: ts.TypeChecker, seen: Set<ts.Node>): string[] {
  const expr = unwrapNode(node);
  if (expr !== node) return resolveComponentStrings(expr as ts.Expression, checker, seen);
  if (ts.isIdentifier(expr)) return identifierStrings(expr, checker, seen);
  if (ts.isPropertyAccessExpression(expr)) return propertyLookup(expr, checker, seen);
  if (ts.isElementAccessExpression(expr)) return elementAccessStrings(expr, checker, seen);
  return ts.isCallExpression(expr) ? callStrings(expr, checker, seen) : [];
}

export function resolveComponentStrings(
  node: ts.Expression | undefined,
  checker: ts.TypeChecker,
  seen = new Set<ts.Node>(),
): string[] {
  if (!node || seen.has(node)) return [];
  seen.add(node);
  const direct = staticStrings(node, checker);
  return direct.length > 0 ? direct : resolveIndirect(node, checker, seen);
}
