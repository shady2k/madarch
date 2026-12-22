import ts from "typescript";
import { propertyName, valueParts } from "./fill-values.ts";
import { entityKey, operationKey, routeKey, type Report } from "./ui-ownership-assets.ts";
import {
  strings,
  mapKeys,
  platformField,
  domainLocale,
  domainOperation,
  domainRelation,
  domainRoute,
  domainType,
  type Ownership,
} from "./ui-ownership-data.ts";
import { lineOf } from "./scan.ts";
const dictionaries = /^(?:FIELD_LABELS|RELATION_LABELS|COLUMN_LABELS|ENTITY_META|AREA_LABELS)$/;
const structuralReceivers = /^(?:item|row|record|entity|where|fields|attributes)$/i;
const relationKey = /^(?:relationType|relationId|relationKind)$/;
const opSink = /^(?:invoke|describe|readOp|hashHref)$/;
const decisions = new Set([
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
]);
function tail(node: ts.Node): string {
  if (ts.isIdentifier(node)) return node.text;
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  return "";
}
function sourceKey(checker: ts.TypeChecker, node: ts.Expression, seen = new Set<ts.Node>()): string {
  if (seen.has(node)) return "";
  seen.add(node);
  const key = tail(node);
  if (positionRules.some(([, pattern]) => pattern.test(key))) return key;
  if (ts.isElementAccessExpression(node)) return strings(checker, node.argumentExpression)[0] ?? "";
  const source = valueParts(checker, node)
    .map((part) => sourceKey(checker, part, seen))
    .find(Boolean);
  return source || key;
}
type Check = (node: ts.Node, rule: string, value: string) => void;
type Context = { checker: ts.TypeChecker; names: Ownership; emit: Check };
const positionRules = [
  ["entity", entityKey, domainType],
  ["relation", relationKey, domainRelation],
  ["route", routeKey, domainRoute],
  ["operation", operationKey, domainOperation],
] as const;
function checkPosition(ctx: Context, key: string, value: ts.Expression): void {
  for (const [rule, pattern, matches] of positionRules) {
    if (!pattern.test(key)) continue;
    for (const text of strings(ctx.checker, value)) {
      if (matches(text, ctx.names)) ctx.emit(value, rule, text);
    }
  }
}
function knownOperation(value: string, names: Ownership): boolean {
  return (
    names.operations.has(value) || (domainOperation(value, names) && names.prefixes.has(value.split(".")[0] ?? ""))
  );
}
function commonValue(ctx: Context, node: ts.Expression): void {
  for (const value of strings(ctx.checker, node)) {
    if (domainLocale(value, ctx.names)) ctx.emit(node, "locale", value);
    if (knownOperation(value, ctx.names)) ctx.emit(node, "operation", value);
    if (/^#?\/?collection\//.test(value) && domainRoute(value, ctx.names)) ctx.emit(node, "route", value);
    if (domainRelation(value, ctx.names)) ctx.emit(node, "relation", value);
  }
}
function domainField(ctx: Context, receiver: ts.Node, key: string): boolean {
  if (!ctx.names.fields.has(key) || platformField(receiver, key)) return false;
  const type = ctx.checker.getTypeAtLocation(receiver);
  const member = type.getProperty(key);
  return (
    !member ||
    !!type.getProperty("entityType") ||
    (member.declarations?.some((decl) => /\/plugins\/entity\//.test(decl.getSourceFile().fileName)) ?? false)
  );
}
function checkMember(ctx: Context, node: ts.PropertyAccessExpression | ts.ElementAccessExpression): void {
  if (!structuralReceivers.test(tail(node.expression))) return;
  const keys = ts.isPropertyAccessExpression(node) ? [node.name.text] : strings(ctx.checker, node.argumentExpression);
  for (const key of keys) {
    if (domainField(ctx, node.expression, key)) ctx.emit(node, "field", key);
  }
}
function checkProperty(ctx: Context, node: ts.PropertyAssignment): void {
  const key = ts.isComputedPropertyName(node.name)
    ? strings(ctx.checker, node.name.expression)[0]
    : propertyName(ctx.checker, node.name);
  if (!key) return;
  checkPosition(ctx, key, node.initializer);
  if (key === "where" && ts.isObjectLiteralExpression(node.initializer)) checkWhere(ctx, node.initializer);
}
function checkWhere(ctx: Context, where: ts.ObjectLiteralExpression): void {
  for (const field of where.properties) {
    const token = field.name && propertyName(ctx.checker, field.name);
    if (token && ctx.names.fields.has(token)) ctx.emit(field, "field", token);
  }
}
function checkBinding(ctx: Context, node: ts.BindingElement): void {
  if (!ts.isObjectBindingPattern(node.parent)) return;
  const key = node.propertyName ? propertyName(ctx.checker, node.propertyName) : tail(node.name);
  const owner = node.parent.parent;
  const receiver = ts.isVariableDeclaration(owner) ? owner.initializer : undefined;
  if (key && receiver && domainField(ctx, receiver, key)) ctx.emit(node, "field", key);
}
function checkCall(ctx: Context, node: ts.CallExpression): void {
  const first = node.arguments[0];
  if (!first) return;
  const name = tail(node.expression);
  if (name === "test") checkRegex(ctx, node.expression, first);
  if (opSink.test(name)) {
    const value = name === "hashHref" ? node.arguments[1] : first;
    if (value) checkPosition(ctx, "operation", value);
  }
  if (name === "includes" && ts.isPropertyAccessExpression(node.expression))
    checkPosition(ctx, sourceKey(ctx.checker, first), node.expression.expression);
}
function checkRegex(ctx: Context, callee: ts.Expression, value: ts.Expression): void {
  if (
    !ts.isPropertyAccessExpression(callee) ||
    !/(?:name|prefix|entityType|entityKind|collection)/i.test(value.getText())
  )
    return;
  const pattern = callee.expression;
  for (const receiver of [pattern, ...valueParts(ctx.checker, pattern)]) {
    if (!ts.isRegularExpressionLiteral(receiver)) continue;
    const words = receiver.text.slice(1, receiver.text.lastIndexOf("/")).match(/[a-z][a-z0-9-]+/gi) ?? [];
    if (words.some((word) => [...ctx.names.prefixes].some((prefix) => prefix.split("-").includes(word.toLowerCase()))))
      ctx.emit(receiver, "entity-pattern", receiver.text);
  }
}
function checkDecision(ctx: Context, node: ts.Node): void {
  if (ts.isBinaryExpression(node) && decisions.has(node.operatorToken.kind)) {
    checkPosition(ctx, sourceKey(ctx.checker, node.left), node.right);
    checkPosition(ctx, sourceKey(ctx.checker, node.right), node.left);
  }
  if (ts.isCaseClause(node) && ts.isSwitchStatement(node.parent.parent))
    checkPosition(ctx, sourceKey(ctx.checker, node.parent.parent.expression), node.expression);
}
function checkValue(ctx: Context, node: ts.Node): void {
  if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) commonValue(ctx, node);
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) commonValue(ctx, node);
  if (ts.isIdentifier(node) && dictionaries.test(node.text)) ctx.emit(node, "dictionary", node.text);
}
function checkJsx(ctx: Context, node: ts.JsxAttribute): void {
  const initializer = node.initializer;
  const value = initializer && ts.isJsxExpression(initializer) ? initializer.expression : initializer;
  if (value) checkPosition(ctx, node.name.getText(), value);
}
function checkMap(ctx: Context, node: ts.Node): void {
  if (!ts.isNewExpression(node) || node.expression.getText() !== "Map") return;
  for (const key of mapKeys(ctx.checker, node.arguments?.[0])) {
    if (domainType(key, ctx.names) || ctx.names.fields.has(key)) ctx.emit(node, "dictionary", key);
  }
}
function checkSyntax(ctx: Context, node: ts.Node): void {
  if (ts.isPropertyAssignment(node)) checkProperty(ctx, node);
  if (ts.isBindingElement(node)) checkBinding(ctx, node);
  if (ts.isCallExpression(node)) checkCall(ctx, node);
  if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) checkMember(ctx, node);
  if (ts.isJsxAttribute(node)) checkJsx(ctx, node);
}
export function checkTs(sf: ts.SourceFile, checker: ts.TypeChecker, names: Ownership, report: Report): void {
  const emit: Check = (node, rule, value) => {
    report(rule, lineOf(sf, node.getStart(sf)), value);
  };
  const ctx = { checker, names, emit };
  const visit = (node: ts.Node): void => {
    checkValue(ctx, node);
    checkMap(ctx, node);
    checkDecision(ctx, node);
    checkSyntax(ctx, node);
    ts.forEachChild(node, visit);
  };
  visit(sf);
}
