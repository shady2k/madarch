import ts from "typescript";

export function resolveSymbol(checker: ts.TypeChecker, node: ts.Node): ts.Symbol | undefined {
  const symbol = checker.getSymbolAtLocation(node);
  return symbol && (symbol.flags & ts.SymbolFlags.Alias) !== 0 ? checker.getAliasedSymbol(symbol) : symbol;
}

function initializer(checker: ts.TypeChecker, node: ts.Node): ts.Expression | undefined {
  const symbol = valueSymbol(checker, node);
  const decl = symbol?.valueDeclaration;
  if (!decl) return undefined;
  if (ts.isPropertyAssignment(decl)) return decl.initializer;
  if (ts.isShorthandPropertyAssignment(decl)) return decl.name;
  return ts.isVariableDeclaration(decl) ? decl.initializer : undefined;
}

export function initializers(checker: ts.TypeChecker, node: ts.Node): readonly ts.Expression[] {
  const decl = valueSymbol(checker, node)?.valueDeclaration;
  if (decl && ts.isBindingElement(decl)) return bindingValues(checker, decl);
  const value = initializer(checker, node);
  return value ? [value] : [];
}

function valueSymbol(checker: ts.TypeChecker, node: ts.Node): ts.Symbol | undefined {
  return ts.isShorthandPropertyAssignment(node.parent)
    ? checker.getShorthandAssignmentValueSymbol(node.parent)
    : resolveSymbol(checker, node);
}

function bindingValues(checker: ts.TypeChecker, decl: ts.BindingElement): ts.Expression[] {
  const projected = bindingMember(checker, decl);
  return [projected, decl.initializer].filter((value) => value !== undefined);
}

function bindingMember(checker: ts.TypeChecker, decl: ts.BindingElement): ts.Expression | undefined {
  const container = decl.parent.parent;
  if (!ts.isVariableDeclaration(container) || !container.initializer) return undefined;
  const key = bindingKey(checker, decl);
  if (!key) return undefined;
  const source = container.initializer;
  const member = checker.getTypeAtLocation(source).getProperty(key)?.valueDeclaration;
  if (member && ts.isPropertyAssignment(member)) return member.initializer;
  return undefined;
}

function bindingKey(checker: ts.TypeChecker, decl: ts.BindingElement): string | undefined {
  if (!ts.isObjectBindingPattern(decl.parent)) return undefined;
  if (decl.propertyName) return propertyName(checker, decl.propertyName);
  return ts.isIdentifier(decl.name) ? decl.name.text : undefined;
}

export function isMutableReference(checker: ts.TypeChecker, node: ts.Node): boolean {
  const decl = valueSymbol(checker, node)?.valueDeclaration;
  return !!decl && ts.isVariableDeclaration(decl) && (decl.parent.flags & ts.NodeFlags.Const) === 0;
}

export function literalStrings(type: ts.Type): string[] {
  if (type.isUnion()) return type.types.flatMap(literalStrings);
  return type.isStringLiteral() ? [type.value] : [];
}

export function propertyName(checker: ts.TypeChecker, name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) return name.text;
  if (!ts.isComputedPropertyName(name)) return undefined;
  const type = checker.getTypeAtLocation(name.expression);
  return type.isStringLiteral() ? type.value : undefined;
}

export function knownStrings(checker: ts.TypeChecker, node: ts.Expression, seen = new Set<ts.Node>()): string[] {
  if (seen.has(node)) return [];
  seen.add(node);
  if (ts.isStringLiteralLike(node)) return [node.text];
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken)
    return concatStrings(checker, node, seen);
  const nested = valueParts(checker, node);
  const type = checker.getTypeAtLocation(node);
  return [...literalStrings(type), ...nested.flatMap((part) => knownStrings(checker, part, seen))];
}

function concatStrings(checker: ts.TypeChecker, node: ts.BinaryExpression, seen: Set<ts.Node>): string[] {
  const left = knownStrings(checker, node.left, new Set(seen));
  const right = knownStrings(checker, node.right, new Set(seen));
  return left.flatMap((prefix) => right.map((suffix) => prefix + suffix));
}

export function valueParts(checker: ts.TypeChecker, node: ts.Expression): readonly ts.Expression[] {
  if (ts.isArrayLiteralExpression(node)) return node.elements;
  const inner = unwrap(node);
  if (inner) return [inner];
  if (ts.isConditionalExpression(node)) return [node.whenTrue, node.whenFalse];
  if (ts.isCallExpression(node) && node.expression.getText() === "Object.freeze") return node.arguments;
  return initializers(checker, node);
}

function unwrap(node: ts.Expression): ts.Expression | undefined {
  if (
    ts.isSpreadElement(node) ||
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isTypeAssertionExpression(node) ||
    ts.isNonNullExpression(node)
  )
    return node.expression;
  return undefined;
}
