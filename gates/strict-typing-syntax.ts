import ts from "typescript";

export type StrictTypingRule = "strict-typing/any" | "strict-typing/unknown" | "strict-typing/double-cast";

function unwrap(node: ts.Node): ts.Node {
  while (ts.isParenthesizedExpression(node)) node = node.expression;
  return node;
}

function isAssertion(node: ts.Node): node is ts.AsExpression | ts.TypeAssertion {
  return ts.isAsExpression(node) || ts.isTypeAssertionExpression(node);
}

function isDoubleCast(node: ts.TypeNode): boolean {
  if (ts.isParenthesizedTypeNode(node)) return false;
  let target: ts.TypeNode = node;
  while (ts.isParenthesizedTypeNode(target.parent)) target = target.parent;
  const assertion = target.parent;
  if (!isAssertion(assertion) || assertion.type !== target) return false;
  let outer = assertion.parent;
  while (ts.isParenthesizedExpression(outer) || ts.isNonNullExpression(outer)) outer = outer.parent;
  return isAssertion(outer);
}

const TOP_TYPE_FLAGS =
  ts.TypeFlags.String |
  ts.TypeFlags.Number |
  ts.TypeFlags.Boolean |
  ts.TypeFlags.BigInt |
  ts.TypeFlags.ESSymbol |
  ts.TypeFlags.Null |
  ts.TypeFlags.Undefined;

function isEmptyObjectType(type: ts.Type, checker: ts.TypeChecker): boolean {
  return Boolean(
    type.flags & ts.TypeFlags.Object &&
    type.getProperties().length === 0 &&
    checker.getIndexInfosOfType(type).length === 0 &&
    type.getCallSignatures().length === 0 &&
    type.getConstructSignatures().length === 0,
  );
}

function unionTopFlags(types: readonly ts.Type[]): { flags: number; hasTop: boolean; hasObject: boolean } {
  let flags = 0;
  for (const type of types) {
    if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return { flags, hasTop: true, hasObject: false };
    flags |= type.flags;
  }
  return { flags, hasTop: false, hasObject: Boolean(flags & ts.TypeFlags.NonPrimitive) };
}

function isTopTypeUnion(node: ts.UnionTypeNode, checker: ts.TypeChecker): boolean {
  const types = node.types.map((member) => checker.getTypeAtLocation(member));
  const { flags, hasTop, hasObject } = unionTopFlags(types);
  if (hasTop) return true;
  const hasNullish =
    (flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)) === (ts.TypeFlags.Null | ts.TypeFlags.Undefined);
  const hasEmpty = types.some((type) => isEmptyObjectType(type, checker));
  return (hasEmpty && hasNullish) || (hasObject && (flags & TOP_TYPE_FLAGS) === TOP_TYPE_FLAGS);
}

function isJsonParse(node: ts.Node, checker: ts.TypeChecker): boolean {
  const name = jsonParseName(node);
  if (!name) return false;
  const declarations = checker.getSymbolAtLocation(name)?.declarations;
  return Boolean(declarations?.length && declarations.every((d) => d.getSourceFile().hasNoDefaultLib));
}

function isRawInput(node: ts.Node, checker: ts.TypeChecker): boolean {
  const input = unwrap(node);
  if (!ts.isAwaitExpression(input)) return isJsonParse(input, checker);
  const call = unwrap(input.expression);
  if (!ts.isCallExpression(call) || ts.isCallChain(call) || !ts.isPropertyAccessExpression(call.expression))
    return false;
  const method = call.expression.name;
  if (method.text !== "json") return false;
  return Boolean(checker.getSymbolAtLocation(method)?.declarations?.some(isHttpBodyMethod));
}

function isHttpBodyMethod(declaration: ts.Declaration): boolean {
  const parent = declaration.parent;
  if (!ts.isInterfaceDeclaration(parent)) return false;
  const file = declaration.getSourceFile();
  return parent.name.text === "Body" && (file.hasNoDefaultLib || file.fileName.includes("/undici-types/"));
}

function jsonParseName(node: ts.Node): ts.MemberName | undefined {
  if (!ts.isCallExpression(node) || ts.isCallChain(node) || !ts.isPropertyAccessExpression(node.expression)) {
    return undefined;
  }
  const { expression, name } = node.expression;
  return ts.isIdentifier(expression) && expression.text === "JSON" && name.text === "parse" ? name : undefined;
}

function isZodSchema(node: ts.Node, checker: ts.TypeChecker): boolean {
  const type = checker.getTypeAtLocation(node);
  if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return false;
  const parse = type.getProperty("parse");
  const declaredByZod = parse?.declarations?.some((d) => d.getSourceFile().fileName.includes("/node_modules/zod/"));
  const outputs = parse && checker.getTypeOfSymbolAtLocation(parse, node).getCallSignatures();
  return Boolean(
    declaredByZod &&
    outputs?.length &&
    outputs.every((signature) => !hasUnsafeType(checker.getReturnTypeOfSignature(signature), checker, node)),
  );
}

function hasUnsafeType(type: ts.Type, checker: ts.TypeChecker, node: ts.Node, seen = new Set<ts.Type>()): boolean {
  if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return true;
  if (seen.has(type)) return false;
  seen.add(type);
  const unsafe = (child: ts.Type): boolean => hasUnsafeType(child, checker, node, seen);
  if (type.isUnionOrIntersection()) return type.types.some(unsafe);
  if (!(type.flags & ts.TypeFlags.Object)) return false;
  return (
    checker.getIndexInfosOfType(type).some((index) => unsafe(index.type)) ||
    type.getProperties().some((property) => unsafe(checker.getTypeOfSymbolAtLocation(property, node)))
  );
}

function consumesWithSchema(node: ts.Node, checker: ts.TypeChecker): boolean {
  const call = node.parent;
  if (
    !ts.isCallExpression(call) ||
    ts.isCallChain(call) ||
    call.arguments[0] !== node ||
    !ts.isPropertyAccessExpression(call.expression)
  ) {
    return false;
  }
  const { expression, name } = call.expression;
  return (name.text === "parse" || name.text === "safeParse") && isZodSchema(expression, checker);
}

function isValidatedInput(node: ts.TypeNode, checker: ts.TypeChecker): boolean {
  let parent: ts.Node = node.parent;
  while (ts.isParenthesizedTypeNode(parent)) parent = parent.parent;
  if (isAssertion(parent)) {
    let raw: ts.Node = parent;
    while (ts.isParenthesizedExpression(raw.parent)) raw = raw.parent;
    return isRawInput(parent.expression, checker) && consumesWithSchema(raw, checker);
  }
  return ts.isVariableDeclaration(parent) && isImmediatelyReturned(parent, checker);
}

function isImmediatelyReturned(decl: ts.VariableDeclaration, checker: ts.TypeChecker): boolean {
  const { name, initializer } = decl;
  if (!initializer || !ts.isIdentifier(name) || !isRawInput(initializer, checker)) return false;
  const arg = immediatelyReturnedArgument(decl);
  return Boolean(
    arg &&
    ts.isIdentifier(arg) &&
    checker.getSymbolAtLocation(arg) === checker.getSymbolAtLocation(name) &&
    consumesWithSchema(arg, checker),
  );
}

function immediatelyReturnedArgument(decl: ts.VariableDeclaration): ts.Expression | undefined {
  const list = decl.parent;
  if (!ts.isVariableDeclarationList(list) || list.declarations.length !== 1 || !(list.flags & ts.NodeFlags.Const)) {
    return undefined;
  }
  const next = nextStatement(list.parent);
  const expression = next && ts.isReturnStatement(next) ? next.expression : undefined;
  return expression && ts.isCallExpression(expression) ? expression.arguments[0] : undefined;
}

function nextStatement(statement: ts.Node): ts.Statement | undefined {
  if (!ts.isVariableStatement(statement) || !ts.isBlock(statement.parent)) return undefined;
  const statements = statement.parent.statements;
  return statements[statements.indexOf(statement) + 1];
}

const VALIDATOR_OR_TRANSPORT =
  /^(?:invoke|parse|validate|safeParse|readEntityList|safeArgsFor|(?:parse|validate)[A-Z]\w*)$/;

function isDirectParameterType(node: ts.TypeNode): ts.ParameterDeclaration | undefined {
  let current: ts.Node = node;
  while (ts.isParenthesizedTypeNode(current.parent)) current = current.parent;
  return ts.isParameter(current.parent) && current.parent.type === current ? current.parent : undefined;
}

function isLibPromiseMethod(callee: ts.PropertyAccessExpression, checker: ts.TypeChecker): boolean {
  const method = callee.name.text;
  if (method !== "catch" && method !== "then") return false;
  const declarations = checker.getSymbolAtLocation(callee.name)?.declarations;
  return Boolean(declarations?.length && declarations.every((d) => d.getSourceFile().hasNoDefaultLib));
}

function isPromiseRejectHandler(call: ts.CallExpression, fn: ts.Expression, checker: ts.TypeChecker): boolean {
  if (!ts.isPropertyAccessExpression(call.expression) || !isLibPromiseMethod(call.expression, checker)) return false;
  const method = call.expression.name.text;
  return (method === "catch" && call.arguments[0] === fn) || (method === "then" && call.arguments[1] === fn);
}

function isCatchErrorParameter(param: ts.ParameterDeclaration, checker: ts.TypeChecker): boolean {
  const fn = param.parent;
  const isCallback = ts.isArrowFunction(fn) || ts.isFunctionExpression(fn);
  if (!isCallback || fn.parameters[0] !== param) return false;
  return ts.isCallExpression(fn.parent) && isPromiseRejectHandler(fn.parent, fn, checker);
}

function isCatchVariable(node: ts.TypeNode): boolean {
  let current: ts.Node = node;
  while (ts.isParenthesizedTypeNode(current.parent)) current = current.parent;
  return ts.isVariableDeclaration(current.parent) && ts.isCatchClause(current.parent.parent);
}

function declarationName(node: ts.Node): string | undefined {
  if (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node) || ts.isMethodSignature(node)) {
    return node.name && ts.isIdentifier(node.name) ? node.name.text : undefined;
  }
  return undefined;
}

function ownerName(owner: ts.Node): string | undefined {
  if (ts.isTypeAliasDeclaration(owner)) return owner.name.text;
  const isNamedOwner =
    ts.isVariableDeclaration(owner) || ts.isPropertySignature(owner) || ts.isPropertyAssignment(owner);
  return isNamedOwner && ts.isIdentifier(owner.name) ? owner.name.text : undefined;
}

function isSignatureWithPredicate(fn: ts.Node): boolean {
  return (
    (ts.isFunctionLike(fn) || ts.isFunctionTypeNode(fn) || ts.isMethodSignature(fn)) &&
    Boolean(fn.type && ts.isTypePredicateNode(fn.type))
  );
}

const TRANSPORT_NAMES = /^(?:invoke|Invoke|readEntityList|safeArgsFor)$/;

function returnsConcreteType(fn: ts.Node, checker: ts.TypeChecker): boolean {
  if (!ts.isFunctionLike(fn) && !ts.isFunctionTypeNode(fn) && !ts.isMethodSignature(fn)) return false;
  if (!fn.type) return false;
  const returnType = checker.getTypeAtLocation(fn.type);
  return !hasUnsafeType(returnType, checker, fn);
}

function isSdkTransportSignature(fn: ts.Node, name: string | undefined): boolean {
  if (!name || !TRANSPORT_NAMES.test(name)) return false;
  return ts.isFunctionTypeNode(fn) || ts.isMethodSignature(fn) || ts.isTypeAliasDeclaration(fn.parent);
}

function isValidatorOrTransportParam(param: ts.ParameterDeclaration, checker: ts.TypeChecker): boolean {
  const fn = param.parent;
  if (isSignatureWithPredicate(fn)) return true;
  const name = declarationName(fn) ?? ownerName(fn.parent);
  if (isSdkTransportSignature(fn, name)) return true;
  return name !== undefined && VALIDATOR_OR_TRANSPORT.test(name) && returnsConcreteType(fn, checker);
}

function isAllowedUnknownBoundary(node: ts.TypeNode, checker: ts.TypeChecker): boolean {
  if (isCatchVariable(node)) return true;
  const param = isDirectParameterType(node);
  return param !== undefined && (isCatchErrorParameter(param, checker) || isValidatorOrTransportParam(param, checker));
}

function isUnsafeUnknown(node: ts.Node, checker: ts.TypeChecker): boolean {
  if (ts.isUnionTypeNode(node)) return isTopTypeUnion(node, checker);
  if (node.kind !== ts.SyntaxKind.UnknownKeyword) return false;
  const type = node as ts.KeywordTypeNode;
  return !isAllowedUnknownBoundary(type, checker) && !isValidatedInput(type, checker);
}

export function strictTypingRule(node: ts.Node, checker: ts.TypeChecker): StrictTypingRule | undefined {
  if (node.kind === ts.SyntaxKind.AnyKeyword) return "strict-typing/any";
  if (ts.isTypeNode(node) && isDoubleCast(node)) return "strict-typing/double-cast";
  return isUnsafeUnknown(node, checker) ? "strict-typing/unknown" : undefined;
}
