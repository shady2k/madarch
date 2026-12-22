import ts from "typescript";
import { initializers, knownStrings, propertyName, resolveSymbol } from "./fill-values.ts";

const graphIdPrefix = /^(node|edge):/;

export function isIdDeclaration(node: ts.Node): boolean {
  if (ts.isVariableDeclaration(node) && node.initializer && isFunctionValue(node.initializer))
    return isIdName(node.name);
  if (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) return isIdName(node.name);
  return false;
}

function isFunctionValue(value: ts.Expression): boolean {
  return ts.isArrowFunction(value) || ts.isFunctionExpression(value);
}

function isIdName(name: ts.Node | undefined): boolean {
  return name?.getText() === "entityId" || name?.getText() === "edgeId";
}

function isHash(checker: ts.TypeChecker, node: ts.Expression): boolean {
  if (isBunMember(checker, node, "hash")) return true;
  const symbol = resolveSymbol(checker, node);
  return (
    symbol?.declarations?.some((d) => {
      const file = d.getSourceFile().fileName;
      return /\/@types\/node\/crypto(?:\.d)?\.ts$/.test(file) && /^(createHash|hash)$/.test(symbol.name);
    }) ?? false
  );
}

function isBunMember(checker: ts.TypeChecker, node: ts.Expression, name: string): boolean {
  if (!ts.isPropertyAccessExpression(node) || node.name.text !== name) return false;
  const receiver = node.expression;
  if (!ts.isIdentifier(receiver) || receiver.text !== "Bun") return false;
  return (
    resolveSymbol(checker, receiver)?.declarations?.every((decl) => decl.getSourceFile().isDeclarationFile) ?? true
  );
}

function usesHash(checker: ts.TypeChecker, node: ts.Node, seen: Set<ts.Node>): boolean {
  if (seen.has(node)) return false;
  seen.add(node);
  if (ts.isCallExpression(node) && callsHash(checker, node, seen)) return true;
  if (isBunHasher(checker, node)) return true;
  if (initializers(checker, node).some((init) => usesHash(checker, init, seen))) return true;
  return ts.forEachChild(node, (child) => usesHash(checker, child, seen) || undefined) ?? false;
}

function isBunHasher(checker: ts.TypeChecker, node: ts.Node): boolean {
  return ts.isNewExpression(node) && isBunMember(checker, node.expression, "CryptoHasher");
}

function callsHash(checker: ts.TypeChecker, call: ts.CallExpression, seen: Set<ts.Node>): boolean {
  if (isHash(checker, call.expression)) return true;
  const declaration = checker.getResolvedSignature(call)?.declaration;
  if (!declaration || !("body" in declaration) || !declaration.body) return false;
  return usesHash(checker, declaration.body, seen);
}

// Seed envelopes key a storage record with the ID already assigned to its fact.
function isFactEnvelope(checker: ts.TypeChecker, template: ts.TemplateExpression): boolean {
  const field = template.parent;
  if (!ts.isPropertyAssignment(field) || !ts.isObjectLiteralExpression(field.parent)) return false;
  const value = template.templateSpans[0]?.expression;
  if (template.templateSpans.length !== 1 || !value || !ts.isPropertyAccessExpression(value)) return false;
  return value.name.text === "id" && hasExistingFact(checker, field.parent, value.expression, template.head.text);
}

function hasExistingFact(
  checker: ts.TypeChecker,
  record: ts.ObjectLiteralExpression,
  entity: ts.Expression,
  prefix: string,
): boolean {
  const fact = record.properties.find((p) => p.name && propertyName(checker, p.name) === "fact");
  if (!fact || !ts.isPropertyAssignment(fact) || !ts.isObjectLiteralExpression(fact.initializer)) return false;
  const kind = factField(checker, fact.initializer, "kind");
  const value = factField(checker, fact.initializer, "value");
  return matchesFactKind(kind, prefix) && value !== undefined && sameEntity(checker, entity, value);
}

function factField(checker: ts.TypeChecker, fact: ts.ObjectLiteralExpression, name: string): ts.Expression | undefined {
  const field = fact.properties.find((p) => p.name && propertyName(checker, p.name) === name);
  if (!field) return undefined;
  if (ts.isPropertyAssignment(field)) return field.initializer;
  return ts.isShorthandPropertyAssignment(field) ? field.name : undefined;
}

function matchesFactKind(kind: ts.Expression | undefined, prefix: string): boolean {
  return kind !== undefined && ts.isStringLiteralLike(kind) && `${kind.text}:` === prefix;
}

function sameEntity(checker: ts.TypeChecker, entity: ts.Expression, value: ts.Expression): boolean {
  const symbol = ts.isIdentifier(entity) ? resolveSymbol(checker, entity) : undefined;
  const target = ts.isShorthandPropertyAssignment(value.parent)
    ? checker.getShorthandAssignmentValueSymbol(value.parent)
    : resolveSymbol(checker, value);
  return symbol !== undefined && symbol === target;
}

export function hasEntityIdShape(checker: ts.TypeChecker, node: ts.Node): boolean {
  if (ts.isTemplateExpression(node)) return isEntityIdTemplate(checker, node);
  if (ts.isCallExpression(node)) return isJoinedId(checker, node);
  if (!ts.isBinaryExpression(node) || node.operatorToken.kind !== ts.SyntaxKind.PlusToken) return false;
  const prefix = prefixPieces(checker, node.left);
  return (
    prefix.some((s) => graphIdPrefix.test(s)) ||
    (prefix.some((s) => s.endsWith("-")) && usesHash(checker, node.right, new Set()))
  );
}

function prefixPieces(checker: ts.TypeChecker, value: ts.Expression): string[] {
  if (ts.isBinaryExpression(value) && value.operatorToken.kind === ts.SyntaxKind.PlusToken)
    return knownStrings(checker, value.right);
  return knownStrings(checker, value);
}

function isEntityIdTemplate(checker: ts.TypeChecker, node: ts.TemplateExpression): boolean {
  if (graphIdPrefix.test(node.head.text)) return !isFactEnvelope(checker, node);
  let prefix = node.head.text;
  for (const span of node.templateSpans) {
    if (prefix.endsWith("-") && usesHash(checker, span.expression, new Set())) return true;
    prefix = span.literal.text;
  }
  return false;
}

function isJoinedId(checker: ts.TypeChecker, call: ts.CallExpression): boolean {
  if (!ts.isPropertyAccessExpression(call.expression)) return false;
  const { expression, name } = call.expression;
  const [separator, ...parts] = call.arguments;
  if (!separator) return false;
  if (name.text === "concat" && knownStrings(checker, separator).includes("-"))
    return parts.some((part) => usesHash(checker, part, new Set()));
  if (name.text !== "join" || !ts.isArrayLiteralExpression(expression)) return false;
  return isIdArray(checker, expression.elements, knownStrings(checker, separator));
}

function isIdArray(
  checker: ts.TypeChecker,
  elements: readonly ts.Expression[],
  separators: readonly string[],
): boolean {
  const [prefix, ...keys] = elements;
  if (!prefix || !keys.length) return false;
  if (separators.includes(":") && knownStrings(checker, prefix).some((s) => s === "node" || s === "edge")) return true;
  return separators.includes("-") && keys.some((key) => usesHash(checker, key, new Set()));
}

export function isJoinCall(node: ts.Node): boolean {
  return (
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    (node.expression.name.text === "join" || node.expression.name.text === "concat")
  );
}
