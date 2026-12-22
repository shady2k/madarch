import ts from "typescript";

const GLOBAL_REFS = new Set(["Bun", "globalThis", "process"]);
export type Ref = "Bun" | "globalThis" | "process";
export type Aliases = ReadonlyMap<string, Ref>;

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

function memberName(node: ts.PropertyAccessExpression | ts.ElementAccessExpression): string | undefined {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  return ts.isStringLiteralLike(node.argumentExpression) ? node.argumentExpression.text : undefined;
}

function accessRef(
  node: ts.PropertyAccessExpression | ts.ElementAccessExpression,
  aliases: Aliases,
): Ref | undefined {
  const member = memberName(node);
  if (member !== "Bun" && member !== "process") return undefined;
  return refOf(node.expression, aliases) === "globalThis" ? member : undefined;
}

export function refOf(expr: ts.Expression, aliases: Aliases): Ref | undefined {
  const node = unwrap(expr);
  if (ts.isIdentifier(node))
    return GLOBAL_REFS.has(node.text) ? (node.text as Ref) : aliases.get(node.text);
  if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) return accessRef(node, aliases);
  return undefined;
}

export function keyOf(name: ts.PropertyName): string {
  return ts.isIdentifier(name) || ts.isStringLiteralLike(name) ? name.text : "";
}

export function boundKey(el: ts.BindingElement): string {
  if (el.propertyName) return keyOf(el.propertyName);
  return ts.isIdentifier(el.name) ? el.name.text : "";
}

function recordAliases(node: ts.Node, aliases: Map<string, Ref>): void {
  if (!ts.isVariableDeclaration(node) && !ts.isParameter(node)) return;
  if (!node.initializer || !ts.isIdentifier(node.name)) return;
  const ref = refOf(node.initializer, aliases);
  if (ref) aliases.set(node.name.text, ref);
}

function recordGlobalBinding(node: ts.VariableDeclaration, aliases: Map<string, Ref>): void {
  if (!node.initializer || !ts.isObjectBindingPattern(node.name)) return;
  if (refOf(node.initializer, aliases) !== "globalThis") return;
  for (const el of node.name.elements) {
    const key = boundKey(el);
    if ((key === "Bun" || key === "process") && ts.isIdentifier(el.name)) aliases.set(el.name.text, key);
  }
}

export function collectAliases(source: ts.SourceFile, aliases: Map<string, Ref>): void {
  const visit = (node: ts.Node): void => {
    recordAliases(node, aliases);
    if (ts.isVariableDeclaration(node)) recordGlobalBinding(node, aliases);
    ts.forEachChild(node, visit);
  };
  visit(source);
}

const isLoaderCallee = (node: ts.Expression): boolean =>
  node.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node) && node.text === "require");

function isModuleCall(callee: ts.Expression, aliases: Aliases): boolean {
  const node = unwrap(callee);
  if (isLoaderCallee(node)) return true;
  if (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) return false;
  const member = memberName(node);
  const base = refOf(node.expression, aliases);
  return member === "getBuiltinModule" ? base === "process" : member === "require" && base === "globalThis";
}

const stringSpec = (node: ts.Node | undefined): string | undefined =>
  node && ts.isStringLiteralLike(node) ? node.text : undefined;

function importEqualsSpec(node: ts.ImportEqualsDeclaration): string | undefined {
  const ref = node.moduleReference;
  return ts.isExternalModuleReference(ref) ? stringSpec(ref.expression) : undefined;
}

function callSpec(node: ts.Node, aliases: Aliases): string | undefined {
  if (!ts.isCallExpression(node) || !isModuleCall(node.expression, aliases)) return undefined;
  return stringSpec(node.arguments[0]);
}

export function moduleSpec(node: ts.Node, aliases: Aliases): string | undefined {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return stringSpec(node.moduleSpecifier);
  if (ts.isImportEqualsDeclaration(node)) return importEqualsSpec(node);
  return callSpec(node, aliases);
}

export function bunMethod(node: ts.Node, aliases: Aliases): string | undefined {
  if (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) return undefined;
  return refOf(node.expression, aliases) === "Bun" ? memberName(node) : undefined;
}
