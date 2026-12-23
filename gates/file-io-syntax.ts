import ts from "typescript";

type Ref = "Bun" | "process" | "require" | "global";
const GLOBAL_NAMES = new Set(["globalThis", "global", "self", "window"]);
const DIRECT_REFS = new Set(["Bun", "process", "require"]);

export function unwrap(expr: ts.Expression): ts.Expression {
  let node = expr;
  while (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isTypeAssertionExpression(node)
  )
    node = node.expression;
  return node;
}

export function memberName(node: ts.PropertyAccessExpression | ts.ElementAccessExpression): string | undefined {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  return ts.isStringLiteralLike(node.argumentExpression) ? node.argumentExpression.text : undefined;
}

function accessRef(node: ts.PropertyAccessExpression | ts.ElementAccessExpression): Ref | undefined {
  const member = memberName(node);
  if (!member || !DIRECT_REFS.has(member)) return undefined;
  return refOf(node.expression) === "global" ? (member as Ref) : undefined;
}

export function refOf(expr: ts.Expression): Ref | undefined {
  const node = unwrap(expr);
  if (ts.isIdentifier(node)) {
    if (DIRECT_REFS.has(node.text)) return node.text as Ref;
    if (GLOBAL_NAMES.has(node.text)) return "global";
  }
  if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) return accessRef(node);
  return undefined;
}

function keyOf(name: ts.PropertyName): string {
  return ts.isIdentifier(name) || ts.isStringLiteralLike(name) ? name.text : "";
}

function boundKey(el: ts.BindingElement): string {
  if (el.propertyName) return keyOf(el.propertyName);
  return ts.isIdentifier(el.name) ? el.name.text : "";
}

function bindingKeys(pattern: ts.ObjectBindingPattern): string[] {
  return pattern.elements.flatMap((el) => {
    const key = boundKey(el);
    const nested = ts.isObjectBindingPattern(el.name) ? bindingKeys(el.name) : [];
    return [key, ...nested];
  });
}

function literalKeys(pattern: ts.ObjectLiteralExpression): string[] {
  return pattern.properties.flatMap((prop) => {
    if (ts.isShorthandPropertyAssignment(prop)) return [prop.name.text];
    if (!ts.isPropertyAssignment(prop)) return [];
    const value = unwrap(prop.initializer);
    const nested = ts.isObjectLiteralExpression(value) ? literalKeys(value) : [];
    return [keyOf(prop.name), ...nested];
  });
}

export function patternKeys(pattern: ts.Node): readonly string[] {
  if (ts.isObjectBindingPattern(pattern)) return bindingKeys(pattern);
  if (ts.isObjectLiteralExpression(pattern)) return literalKeys(pattern);
  return [];
}

const isLoaderCallee = (node: ts.Expression): boolean => {
  const callee = unwrap(node);
  if (callee.kind === ts.SyntaxKind.ImportKeyword) return true;
  if (ts.isIdentifier(callee)) return callee.text === "require";
  if (!ts.isPropertyAccessExpression(callee) && !ts.isElementAccessExpression(callee)) return false;
  return memberName(callee) === "require" || memberName(callee) === "getBuiltinModule";
};

const stringSpec = (node: ts.Node | undefined): string | undefined =>
  node && ts.isStringLiteralLike(node) ? node.text : undefined;

function importEqualsSpec(node: ts.ImportEqualsDeclaration): string | undefined {
  const ref = node.moduleReference;
  return ts.isExternalModuleReference(ref) ? stringSpec(ref.expression) : undefined;
}

function callSpec(node: ts.Node): string | undefined {
  if (!ts.isCallExpression(node) || !isLoaderCallee(node.expression)) return undefined;
  return stringSpec(node.arguments[0]);
}

export function moduleSpec(node: ts.Node): string | undefined {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return stringSpec(node.moduleSpecifier);
  if (ts.isImportEqualsDeclaration(node)) return importEqualsSpec(node);
  return callSpec(node);
}
