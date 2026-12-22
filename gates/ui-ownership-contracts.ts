import ts from "typescript";
import { literalStrings, propertyName, resolveSymbol, valueParts } from "./fill-values.ts";
import type { Context } from "./ui-ownership-assets.ts";

const contract = /\/packages\/contracts\/ui\/src\//;
const contractLiteralProperty = /^(?:slot|kind)$/;

export function isUiContractLiteral(checker: ts.TypeChecker, expression: ts.Expression, value: string): boolean {
  return allContractLiteral(checker, expression, value, new Set());
}

function allContractLiteral(
  checker: ts.TypeChecker,
  node: ts.Expression,
  value: string,
  seen: ReadonlySet<ts.Expression>,
): boolean {
  if (seen.has(node)) return false;
  if (directContractLiterals(checker, node).includes(value)) return true;
  if (ts.isIdentifier(node) && isMutableVariable(checker, node)) return false;
  const parts = valueParts(checker, node);
  const next = new Set(seen).add(node);
  return parts.length > 0 && parts.every((part) => allContractLiteral(checker, part, value, next));
}

function isMutableVariable(checker: ts.TypeChecker, node: ts.Identifier): boolean {
  const decl = resolveSymbol(checker, node)?.valueDeclaration;
  return Boolean(decl && ts.isVariableDeclaration(decl) && (decl.parent.flags & ts.NodeFlags.Const) === 0);
}

export function contractIncludesValues(ctx: Context, node: ts.ArrayLiteralExpression): readonly string[] {
  const arg = includesArgument(node);
  if (!arg) return [];
  const target = unwrapStringCall(ctx.checker, arg);
  if (!ts.isPropertyAccessExpression(target)) return [];
  const direct = directContractLiterals(ctx.checker, target);
  return direct.length ? direct : ctx.contractLiterals(target.expression, target.name.text);
}

export function contractKeyofTupleKey(checker: ts.TypeChecker, node: ts.ArrayLiteralExpression): string | undefined {
  const [first] = node.elements;
  if (node.elements.length !== 2 || !first || !ts.isStringLiteral(first)) return undefined;
  const keyType = tupleKeyType(node);
  const owner = keyType && contractKeyofOwner(checker, keyType);
  return owner && isContractSymbol(owner.getProperty(first.text)) ? first.text : undefined;
}

function includesArgument(node: ts.ArrayLiteralExpression): ts.Expression | undefined {
  const access = node.parent;
  if (!ts.isPropertyAccessExpression(access) || access.expression !== node || access.name.text !== "includes")
    return undefined;
  const call = access.parent;
  if (!ts.isCallExpression(call) || call.expression !== access || call.arguments.length !== 1) return undefined;
  return call.arguments[0];
}

function tupleKeyType(node: ts.ArrayLiteralExpression): ts.TypeNode | undefined {
  const tuple = contextualTupleType(node);
  if (!tuple || tuple.elements.length !== 2) return undefined;
  const [keyType, valueType] = tuple.elements;
  return keyType && valueType?.kind === ts.SyntaxKind.StringKeyword ? keyType : undefined;
}

function directContractLiterals(checker: ts.TypeChecker, node: ts.Expression): readonly string[] {
  const property = contractProperty(checker, node);
  if (!property?.declarations?.length) return [];
  if (!property.declarations.every((decl) => contractPropertyDecl(checker, decl, property.name))) return [];
  return property.declarations.flatMap((decl) => literalStrings(checker.getTypeAtLocation(decl)));
}

function contractProperty(checker: ts.TypeChecker, node: ts.Expression): ts.Symbol | undefined {
  if (ts.isPropertyAccessExpression(node) && contractLiteralProperty.test(node.name.text))
    return checker.getSymbolAtLocation(node.name);
  const binding = resolveSymbol(checker, node)?.valueDeclaration;
  return binding && ts.isBindingElement(binding) ? boundContractProperty(checker, binding) : undefined;
}

function boundContractProperty(checker: ts.TypeChecker, binding: ts.BindingElement): ts.Symbol | undefined {
  if (!ts.isObjectBindingPattern(binding.parent)) return undefined;
  const key = binding.propertyName ? propertyName(checker, binding.propertyName) : binding.name.getText();
  if (key && contractLiteralProperty.test(key)) return checker.getTypeAtLocation(binding.parent).getProperty(key);
  return undefined;
}

function contractPropertyDecl(checker: ts.TypeChecker, declaration: ts.Declaration, key: string): boolean {
  if (contract.test(declaration.getSourceFile().fileName)) return true;
  if (!ts.isPropertySignature(declaration) || !declaration.type) return false;
  const object = indexedPropertyOwner(declaration.type, key);
  if (!object) return false;
  return isContractSymbol(checker.getTypeAtLocation(object).getProperty(key));
}

function indexedPropertyOwner(type: ts.TypeNode, key: string): ts.TypeNode | undefined {
  if (!ts.isIndexedAccessTypeNode(type) || !ts.isLiteralTypeNode(type.indexType)) return undefined;
  const index = type.indexType.literal;
  return ts.isStringLiteral(index) && index.text === key ? type.objectType : undefined;
}

function unwrapStringCall(checker: ts.TypeChecker, expr: ts.Expression): ts.Expression {
  if (!ts.isCallExpression(expr) || expr.arguments.length !== 1) return expr;
  const [arg] = expr.arguments;
  return arg && isNativeString(checker, expr.expression) ? arg : expr;
}

function isNativeString(checker: ts.TypeChecker, callee: ts.Expression): boolean {
  if (!ts.isIdentifier(callee) || callee.text !== "String") return false;
  return checker.getSymbolAtLocation(callee)?.valueDeclaration?.getSourceFile().hasNoDefaultLib ?? false;
}

function contextualTupleType(node: ts.ArrayLiteralExpression): ts.TupleTypeNode | undefined {
  const direct = annotatedType(node.parent);
  if (direct) return unwrapTuple(direct);
  if (!ts.isArrayLiteralExpression(node.parent)) return undefined;
  const arrayType = annotatedType(node.parent.parent);
  return arrayType ? unwrapTuple(arrayElementType(arrayType)) : undefined;
}

function annotatedType(node: ts.Node): ts.TypeNode | undefined {
  if (ts.isVariableDeclaration(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)) return node.type;
  return undefined;
}

function arrayElementType(type: ts.TypeNode): ts.TypeNode | undefined {
  const inner = unwrapType(type);
  if (ts.isArrayTypeNode(inner)) return inner.elementType;
  if (ts.isTypeReferenceNode(inner) && ts.isIdentifier(inner.typeName)) {
    if (/^(?:Readonly)?Array$/.test(inner.typeName.text)) return inner.typeArguments?.[0];
  }
  return undefined;
}

function unwrapTuple(type: ts.TypeNode | undefined): ts.TupleTypeNode | undefined {
  if (!type) return undefined;
  const inner = unwrapType(type);
  return ts.isTupleTypeNode(inner) ? inner : undefined;
}

function unwrapType(type: ts.TypeNode): ts.TypeNode {
  if (ts.isParenthesizedTypeNode(type)) return unwrapType(type.type);
  if (ts.isTypeOperatorNode(type) && type.operator === ts.SyntaxKind.ReadonlyKeyword) return unwrapType(type.type);
  return type;
}

function contractKeyofOwner(checker: ts.TypeChecker, type: ts.TypeNode): ts.Type | undefined {
  const inner = unwrapType(type);
  if (!ts.isTypeOperatorNode(inner) || inner.operator !== ts.SyntaxKind.KeyOfKeyword) return undefined;
  const target = unwrapType(inner.type);
  if (!ts.isTypeReferenceNode(target)) return undefined;
  const symbol = checker.getSymbolAtLocation(target.typeName);
  if (!symbol) return undefined;
  const owner = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  if (!isContractSymbol(owner)) return undefined;
  return checker.getTypeFromTypeNode(target);
}

function isContractSymbol(symbol: ts.Symbol | undefined): boolean {
  return (
    !!symbol?.declarations?.length && symbol.declarations.every((decl) => contract.test(decl.getSourceFile().fileName))
  );
}

export function isContractTupleItem(checker: ts.TypeChecker, item: ts.Expression): boolean {
  return ts.isArrayLiteralExpression(item) && contractKeyofTupleKey(checker, item) !== undefined;
}
