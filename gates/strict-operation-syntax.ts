import ts from "typescript";

export type OperationRule = "strict-typing/string-invoke" | "strict-typing/string-operation-filter";

function propertyText(node: ts.Node): string | undefined {
  if (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) return node.text;
  if (ts.isComputedPropertyName(node) && ts.isStringLiteralLike(node.expression)) return node.expression.text;
  return undefined;
}

function member(node: ts.Node): string | undefined {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) {
    return node.argumentExpression.text;
  }
  return undefined;
}

function unwrap(node: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) || ts.isAsExpression(node)) {
    node = node.expression;
  }
  return node;
}

function invokes(node: ts.Expression, checker: ts.TypeChecker, seen = new Set<ts.Node>()): boolean {
  const callee = unwrap(node);
  if (seen.has(callee)) return false;
  seen.add(callee);
  if (member(callee) === "invoke") return true;
  if (!ts.isIdentifier(callee)) return false;
  if (callee.text === "invoke") return true;
  return Boolean(checker.getSymbolAtLocation(callee)?.declarations?.some((d) => invokeBinding(d, checker, seen)));
}

function invokeBinding(node: ts.Declaration, checker: ts.TypeChecker, seen: Set<ts.Node>): boolean {
  if (ts.isBindingElement(node) && node.propertyName) return propertyText(node.propertyName) === "invoke";
  return Boolean(ts.isVariableDeclaration(node) && node.initializer && invokes(node.initializer, checker, seen));
}

function stringForm(node: ts.Expression): boolean {
  const arg = unwrap(node);
  if (ts.isStringLiteralLike(arg) || ts.isTemplateExpression(arg)) return true;
  return (
    ts.isBinaryExpression(arg) &&
    arg.operatorToken.kind === ts.SyntaxKind.PlusToken &&
    (stringForm(arg.left) || stringForm(arg.right))
  );
}

const FILTERS = new Set(["endsWith", "startsWith", "includes", "indexOf", "lastIndexOf"]);
const DOTTED = /^\.?[a-z][a-z0-9_-]*(?:\.[a-z][a-z0-9_-]*)*\.?$/i;
const OP_NAME = /^(?:op|operation)(?:Name|Id|Key)?$/i;
const OP_OWNER = /^(?:op|operation|descriptor)$/i;

function dottedFragment(node: ts.Expression): string | undefined {
  const arg = unwrap(node);
  if (ts.isStringLiteralLike(arg)) return arg.text.includes(".") && DOTTED.test(arg.text) ? arg.text : undefined;
  if (!ts.isTemplateExpression(arg)) return undefined;
  const fragments = [arg.head.text, ...arg.templateSpans.map((span) => span.literal.text)];
  return fragments.find((fragment) => fragment === "." || (fragment.includes(".") && DOTTED.test(fragment)));
}

function explicitOperationReceiver(node: ts.Expression): boolean {
  const receiver = unwrap(node);
  const name = member(receiver) ?? propertyText(receiver);
  if (name && OP_NAME.test(name)) return true;
  if (!ts.isPropertyAccessExpression(receiver) || receiver.name.text !== "name") return false;
  const owner = member(receiver.expression) ?? propertyText(receiver.expression);
  return owner !== undefined && OP_OWNER.test(owner);
}

export function operationRule(
  node: ts.Node,
  checker: ts.TypeChecker,
  suffixes: ReadonlySet<string>,
): OperationRule | undefined {
  if (ts.isBinaryExpression(node) && isStringComparison(node, suffixes)) {
    return "strict-typing/string-operation-filter";
  }
  return ts.isCallExpression(node) ? operationCallRule(node, checker, suffixes) : undefined;
}

function operationCallRule(
  node: ts.CallExpression,
  checker: ts.TypeChecker,
  suffixes: ReadonlySet<string>,
): OperationRule | undefined {
  const first = node.arguments[0];
  if (!first) return undefined;
  const callee = unwrap(node.expression);
  if (stringForm(first) && invokes(callee, checker)) return "strict-typing/string-invoke";
  if (isStringFilter(callee, first, suffixes) || isRegexFilter(callee, first)) {
    return "strict-typing/string-operation-filter";
  }
  return undefined;
}

function isRegexFilter(callee: ts.Expression, arg: ts.Expression): boolean {
  if (!ts.isPropertyAccessExpression(callee) && !ts.isElementAccessExpression(callee)) return false;
  switch (member(callee)) {
    case "test":
      return ts.isRegularExpressionLiteral(unwrap(callee.expression)) && explicitOperationReceiver(arg);
    case "match":
    case "search":
      return ts.isRegularExpressionLiteral(unwrap(arg)) && explicitOperationReceiver(callee.expression);
    default:
      return false;
  }
}

function isStringComparison(node: ts.BinaryExpression, fragments: ReadonlySet<string>): boolean {
  const operator = node.operatorToken.kind;
  if (operator < ts.SyntaxKind.EqualsEqualsToken || operator > ts.SyntaxKind.ExclamationEqualsEqualsToken) {
    return false;
  }
  return comparesName(node.left, node.right, fragments) || comparesName(node.right, node.left, fragments);
}

function comparesName(receiver: ts.Expression, operand: ts.Expression, fragments: ReadonlySet<string>): boolean {
  const fragment = dottedFragment(operand);
  if (fragment === undefined) return false;
  return explicitOperationReceiver(receiver) || (propertyText(unwrap(receiver)) === "name" && fragments.has(fragment));
}

function isStringFilter(callee: ts.Expression, first: ts.Expression, suffixes: ReadonlySet<string>): boolean {
  if (!ts.isPropertyAccessExpression(callee) && !ts.isElementAccessExpression(callee)) return false;
  const method = member(callee);
  if (!method || !FILTERS.has(method)) return false;
  const fragment = dottedFragment(first);
  return fragment !== undefined && (suffixes.has(fragment) || explicitOperationReceiver(callee.expression));
}

// Names from the operation catalog, typed descriptors and literal calls ground filters on plain string variables.
export function operationFragments(source: ts.SourceFile, into: Set<string>): void {
  const addName = (value: string): void => {
    if (!/^[a-z][a-z0-9_-]*(?:\.[a-z][a-z0-9_-]*)+$/.test(value)) return;
    const parts = value.split(".");
    for (let index = 1; index < parts.length; index += 1) {
      into.add(`${parts.slice(0, index).join(".")}.`);
      into.add(`.${parts.slice(index).join(".")}`);
    }
    into.add(value);
  };
  const visit = (node: ts.Node): void => {
    const name = literalOperationName(node);
    if (name !== undefined) addName(name);
    ts.forEachChild(node, visit);
  };
  visit(source);
}

function literalOperationName(node: ts.Node): string | undefined {
  if (ts.isPropertyAssignment(node)) return definitionName(node);
  if (!ts.isCallExpression(node)) return undefined;
  const arg = node.arguments[0];
  const callee = unwrap(node.expression);
  const name = member(callee) ?? propertyText(callee);
  return arg && ts.isStringLiteralLike(arg) && (name === "invoke" || name === "defineOperation") ? arg.text : undefined;
}

function definitionName(node: ts.PropertyAssignment): string | undefined {
  const value = node.initializer;
  return propertyText(node.name) === "name" && ts.isStringLiteralLike(value) && operationDefinition(node.parent)
    ? value.text
    : undefined;
}

function operationDefinition(node: ts.ObjectLiteralExpression): boolean {
  const fields = new Set(node.properties.map((property) => property.name && propertyText(property.name)));
  return fields.has("mode") && (fields.has("inputSchema") || fields.has("input") || fields.has("access"));
}
