import ts from "typescript";
import { literalStrings, propertyName } from "./fill-values.ts";
import type { Context } from "./ui-ownership-assets.ts";
import {
  domainOperation,
  domainRelation,
  domainType,
  expressionTree,
  strings,
  type Ownership,
} from "./ui-ownership-data.ts";
import { platformSetToken } from "./ui-ownership-platform-tokens.ts";
export function knownOperation(value: string, names: Ownership): boolean {
  return (
    names.operations.has(value) || (domainOperation(value, names) && names.prefixes.has(value.split(".")[0] ?? ""))
  );
}
// Inspect explicit source values. A literal union on a contract-derived value is not a local enumeration.
function explicitStrings(checker: ts.TypeChecker, expression: ts.Expression): string[] {
  return [...expressionTree(checker, expression)]
    .filter(
      (node) =>
        ts.isStringLiteralLike(node) ||
        ts.isTemplateExpression(node) ||
        (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken),
    )
    .flatMap((node) => strings(checker, node));
}
export function checkEntity(ctx: Context, expression: ts.Expression, isPlatform?: (value: string) => boolean): void {
  for (const value of explicitStrings(ctx.checker, expression))
    if (domainType(value, ctx.names) && !isPlatform?.(value)) ctx.emit(expression, "entity", value);
}
function checkCollectionValue(
  ctx: Context,
  expression: ts.Expression,
  dictionary = false,
  contractValues: readonly string[] = [],
  platformField?: string,
): void {
  for (const value of explicitStrings(ctx.checker, expression)) {
    if (!contractValues.includes(value)) checkCollectionToken(ctx, expression, value, dictionary, platformField);
  }
}
function checkCollectionToken(
  ctx: Context,
  expression: ts.Expression,
  value: string,
  dictionary: boolean,
  platformField?: string,
): void {
  if (domainType(value, ctx.names)) ctx.emit(expression, dictionary ? "dictionary" : "entity", value);
  if (domainRelation(value, ctx.names)) ctx.emit(expression, "relation", value);
  if (knownOperation(value, ctx.names)) ctx.emit(expression, "operation", value);
  if (dictionary) checkFieldAndStatus(ctx, expression, value, platformField);
}
function checkFieldAndStatus(ctx: Context, expression: ts.Expression, value: string, platformField?: string): void {
  if (value !== platformField && ctx.names.fields.has(value)) ctx.emit(expression, "field", value);
  if (ctx.names.statuses.has(value)) ctx.emit(expression, "status", value);
}
function checkCollection(ctx: Context, node: ts.NewExpression): void {
  const entries = node.arguments?.[0];
  if (!entries) return;
  const constructor = collectionConstructor(node.expression);
  if (constructor === "Set") checkSet(ctx, node, entries);
  if (constructor === "Map") checkMapKeys(ctx, entries);
}
function checkSet(ctx: Context, node: ts.NewExpression, entries: ts.Expression): void {
  const contractValues = contractSetValues(ctx.checker, node);
  const token = platformSetToken(ctx, node);
  if (token === undefined || !ts.isArrayLiteralExpression(entries)) {
    checkCollectionValue(ctx, entries, true, contractValues);
    return;
  }
  for (const element of entries.elements)
    checkCollectionValue(ctx, element, true, contractValues, ts.isStringLiteral(element) ? token : undefined);
}
function contractSetValues(checker: ts.TypeChecker, node: ts.NewExpression): readonly string[] {
  const type = node.typeArguments?.[0];
  if (!type || !ts.isTypeReferenceNode(type)) return [];
  const symbol = checker.getSymbolAtLocation(type.typeName);
  if (!symbol) return [];
  const owner = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  if (!owner.declarations?.some((decl) => /\/packages\/contracts\/ui\/src\//.test(decl.getSourceFile().fileName)))
    return [];
  return literalStrings(checker.getTypeFromTypeNode(type));
}
function collectionConstructor(node: ts.Expression): string | undefined {
  if (ts.isIdentifier(node)) return node.text;
  if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "globalThis")
    return node.name.text;
  return undefined;
}
function checkMapKeys(ctx: Context, entries: ts.Expression): void {
  for (const entry of expressionTree(ctx.checker, entries)) {
    if (!ts.isArrayLiteralExpression(entry)) continue;
    const key = entry.elements[0];
    if (!key) continue;
    for (const value of explicitStrings(ctx.checker, key))
      if (domainType(value, ctx.names) || ctx.names.fields.has(value)) ctx.emit(key, "dictionary", value);
  }
}
function checkObject(ctx: Context, node: ts.ObjectLiteralExpression, enumerated = false): void {
  const entries = node.properties.flatMap((property) => {
    const key = property.name && propertyName(ctx.checker, property.name);
    return key && domainType(key, ctx.names) ? [{ property, key }] : [];
  });
  for (const { property, key } of entries) {
    // A lone shorthand in a mixed record is commonly a structural member (e.g. a component lookup).
    if (!enumerated && ts.isShorthandPropertyAssignment(property) && entries.length === 1 && node.properties.length > 1)
      continue;
    if (isContextualContractMember(ctx, node, key)) continue;
    ctx.emit(property, "dictionary", key);
  }
}
function isContextualContractMember(ctx: Context, node: ts.ObjectLiteralExpression, key: string): boolean {
  return (
    ctx.checker
      .getContextualType(node)
      ?.getProperty(key)
      ?.declarations?.some((decl) => /\/packages\/contracts\/ui\/src\//.test(decl.getSourceFile().fileName)) ?? false
  );
}
function isKeyedCollectionMethod(ctx: Context, name: ts.MemberName): boolean {
  return (
    ctx.checker.getSymbolAtLocation(name)?.declarations?.some((declaration) => {
      const owner = declaration.parent;
      return (
        ts.isInterfaceDeclaration(owner) &&
        /^(?:Readonly)?(?:Set|Map)$/.test(owner.name.text) &&
        declaration.getSourceFile().hasNoDefaultLib
      );
    }) ?? false
  );
}
function checkMembership(ctx: Context, node: ts.CallExpression): void {
  const callee = node.expression;
  const first = node.arguments[0];
  if (!first || !ts.isPropertyAccessExpression(callee)) return;
  const name = callee.name.text;
  if (ts.isPropertyAccessExpression(callee)) {
    if (name === "has" && isKeyedCollectionMethod(ctx, callee.name)) checkCollectionValue(ctx, first, true);
    if (name === "includes" && ctx.checker.getTypeAtLocation(callee.expression).getNumberIndexType())
      checkCollectionValue(ctx, first);
  }
}
function checkObjectEnumeration(ctx: Context, node: ts.Expression): void {
  for (const source of expressionTree(ctx.checker, node)) {
    if (ts.isObjectLiteralExpression(source)) checkObject(ctx, source, true);
  }
}
function checkCollectionCall(ctx: Context, node: ts.CallExpression): void {
  checkMembership(ctx, node);
  const value = node.arguments[0];
  if (value && /^(?:globalThis\.)?Object\.(?:keys|values|entries)$/.test(node.expression.getText()))
    checkObjectEnumeration(ctx, value);
}
export function checkCollections(ctx: Context, node: ts.Node): void {
  if (ts.isObjectLiteralExpression(node)) checkObject(ctx, node);
  if (ts.isArrayLiteralExpression(node)) {
    for (const item of node.elements) checkCollectionValue(ctx, item);
  }
  if (ts.isNewExpression(node)) checkCollection(ctx, node);
  if (ts.isCallExpression(node)) checkCollectionCall(ctx, node);
  if (ts.isElementAccessExpression(node) && !ts.isStringLiteralLike(node.argumentExpression))
    checkObjectEnumeration(ctx, node.expression);
}
