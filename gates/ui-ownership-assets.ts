import type { JsonValue } from "./scan.ts";
import ts from "typescript";
import { propertyName } from "./fill-values.ts";
import { parsers } from "prettier/plugins/postcss";
import type { ParserOptions } from "prettier";
import { expressionTree, strings, domainOperation, domainType, type Ownership } from "./ui-ownership-data.ts";
export type Report = (rule: string, line: number, value: string) => void;
export const entityKey = /^(?:entityType|entityKind|prefix|data-(?:entity-type|entity-kind|prefix))$/;
export const routeKey = /^(?:route|href|data-route)$/;
export const operationKey = /^(?:operation|operationName|operationId|anyOperation|data-operation)$/;
export function checkJson(text: string, names: Ownership, report: Report): void {
  const visit = (value: JsonValue | undefined, key = ""): void => {
    if (domainLocale(key, names)) report("locale", 1, key);
    if (typeof value === "string" && machineValue(key, value, names)) report("metadata", 1, value);
    if (Array.isArray(value))
      value.forEach((entry: JsonValue | undefined) => {
        visit(entry, key);
      });
    else if (value && typeof value === "object")
      Object.entries(value).forEach(([child, entry]) => {
        visit(entry, child);
      });
  };
  visit(JSON.parse(text) as JsonValue);
}
function machineValue(key: string, value: string, names: Ownership): boolean {
  if (entityKey.test(key)) return domainType(value, names);
  if (routeKey.test(key)) return domainRoute(value, names);
  return operationKey.test(key) && domainOperation(value, names);
}
function cssEscape(_: string, hex: string | undefined, char: string | undefined): string {
  if (!hex) return (char ?? "").replace(/[\r\n\f]/g, "");
  const point = Number.parseInt(hex, 16);
  if (!point || point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff)) return "\ufffd";
  return String.fromCodePoint(point);
}
function selectorToken(text: string): string {
  return text.replace(/^(["'])(.*)\1$/, "$2").replace(/\\(?:([0-9a-f]{1,6})[ \t\r\n\f]?|(\r\n|[\s\S]))/gi, cssEscape);
}
type CssNode = {
  type?: string;
  attribute?: string;
  value?: string;
  nodes?: CssNode[];
  selector?: CssNode;
  source?: { start?: { line?: number } };
};
export async function checkCss(text: string, names: Ownership, report: Report): Promise<void> {
  const ast: CssNode = (await parsers.css.parse(text, { parser: "css" } as ParserOptions)) as CssNode;
  if (ast.type !== "css-root") throw new Error("Cannot parse CSS document");
  visitCss(ast, 1, names, report);
}
function visitCss(node: CssNode, line: number, names: Ownership, report: Report): void {
  const current = node.type === "css-rule" ? cssRuleLine(node, line) : line;
  if (node.type === "selector-attribute") checkAttribute(node, current, names, report);
  if (node.type === "css-rule") {
    if (!isSelector(node.selector)) throw new Error("Cannot parse CSS selector");
    visitCss(node.selector, current, names, report);
  }
  node.nodes?.forEach((child) => {
    visitCss(child, current, names, report);
  });
}
function checkAttribute(node: CssNode, line: number, names: Ownership, report: Report): void {
  if (!node.attribute || !node.value) return;
  const value = selectorToken(node.value);
  if (machineValue(selectorToken(node.attribute).toLowerCase(), value, names)) report("selector", line, value);
}
const isSelector = (node: CssNode | undefined): node is CssNode => node?.type === "selector-root";
const cssRuleLine = (node: CssNode, fallback: number): number => node.source?.start?.line ?? fallback;

export type Context = {
  file: string;
  checker: ts.TypeChecker;
  names: Ownership;
  isContractField: (node: ts.Node, key: string) => boolean;
  contractLiterals: (node: ts.Node, key: string) => readonly string[];
  emit: (node: ts.Node, rule: string, value: string) => void;
};
function domainField(ctx: Context, receiver: ts.Node, key: string): boolean {
  if (!ctx.names.fields.has(key) || platformField(receiver, key)) return false;
  if (ctx.isContractField(receiver, key)) return false;
  const type = ctx.checker.getTypeAtLocation(receiver);
  const member = type.getProperty(key);
  if (member)
    return (
      isEntityRecord(type) ||
      !!member.declarations?.some((decl) => /\/plugins\/entity\//.test(decl.getSourceFile().fileName))
    );
  return type.getStringIndexType()?.flags === ts.TypeFlags.Unknown;
}
function isEntityRecord(type: ts.Type): boolean {
  const discriminator = type.getProperty("entityType");
  // The event envelope has an optional subject type, independent of the event's own shape.
  return discriminator !== undefined && !isEventEnvelope(type, discriminator);
}
function isEventEnvelope(type: ts.Type, discriminator: ts.Symbol): boolean {
  return (
    (discriminator.flags & ts.SymbolFlags.Optional) !== 0 &&
    ["topic", "entityId", "payload"].every((key) => type.getProperty(key) !== undefined)
  );
}
function checkMember(ctx: Context, node: ts.PropertyAccessExpression | ts.ElementAccessExpression): void {
  const keys = ts.isPropertyAccessExpression(node) ? [node.name.text] : strings(ctx.checker, node.argumentExpression);
  for (const key of keys) {
    if (domainField(ctx, node.expression, key)) ctx.emit(node, "field", key);
  }
}
function checkWhere(ctx: Context, where: ts.ObjectLiteralExpression): void {
  for (const field of where.properties) {
    const token = field.name && propertyName(ctx.checker, field.name);
    if (token && ctx.names.fields.has(token)) ctx.emit(field, "field", token);
  }
}
function checkBinding(ctx: Context, node: ts.BindingElement): void {
  if (!ts.isObjectBindingPattern(node.parent)) return;
  const key = node.propertyName
    ? propertyName(ctx.checker, node.propertyName)
    : ts.isIdentifier(node.name)
      ? node.name.text
      : undefined;
  const owner = node.parent.parent;
  const receiver = ts.isVariableDeclaration(owner) ? owner.initializer : undefined;
  if (key && receiver && domainField(ctx, receiver, key)) ctx.emit(node, "field", key);
}

export function checkFieldUse(ctx: Context, node: ts.Node): void {
  if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) checkMember(ctx, node);
  if (ts.isBindingElement(node)) checkBinding(ctx, node);
  checkWhereBinding(ctx, node);
}
function checkWhereBinding(ctx: Context, node: ts.Node): void {
  if (!ts.isPropertyAssignment(node) && !ts.isShorthandPropertyAssignment(node)) return;
  if (propertyName(ctx.checker, node.name) !== "where") return;
  const value = ts.isShorthandPropertyAssignment(node) ? node.name : node.initializer;
  for (const source of expressionTree(ctx.checker, value)) {
    if (ts.isObjectLiteralExpression(source)) checkWhere(ctx, source);
  }
}
// Structural fields read from the graph-query result and entity-runtime schemaView, respectively.
const platformFields: readonly [string, string, readonly string[]][] = [
  ["/plugins/interface/cli/src/graph.ts", "formatGraph", ["status", "text"]],
  ["/plugins/page/catalog/src/model.ts", "kindLabel", ["type"]],
];
function platformField(node: ts.Node, key: string): boolean {
  if (!ts.isIdentifier(node) || node.text !== "row") return false;
  const name = ts.findAncestor(node, ts.isFunctionDeclaration)?.name?.text;
  const file = node.getSourceFile().fileName;
  return platformFields.some(
    ([source, owner, fields]) => file.endsWith(source) && name === owner && fields.includes(key),
  );
}
export function domainRoute(value: string, names: Ownership): boolean {
  const segments = value.replace(/^#?\/?/, "").split("/");
  return segments.some(
    (segment, index) => index > 0 && (domainOperation(segment, names) || domainType(segment, names)),
  );
}
export function domainLocale(key: string, names: Ownership): boolean {
  const field = /^(?:field-|value-)([^:]+)(?::|$)/.exec(key)?.[1];
  return key.startsWith("rel-") || (field !== undefined && names.fields.has(field));
}
