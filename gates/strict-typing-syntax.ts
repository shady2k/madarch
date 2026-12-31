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
  let assertion: ts.Node = node.parent;
  while (ts.isParenthesizedTypeNode(assertion)) assertion = assertion.parent;
  if (!isAssertion(assertion)) return false;
  let outer = assertion.parent;
  while (ts.isParenthesizedExpression(outer) || ts.isNonNullExpression(outer)) outer = outer.parent;
  return isAssertion(outer);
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

export function strictTypingRule(node: ts.Node, checker: ts.TypeChecker): StrictTypingRule | undefined {
  if (node.kind === ts.SyntaxKind.AnyKeyword) return "strict-typing/any";
  if (node.kind !== ts.SyntaxKind.UnknownKeyword) return undefined;
  const type = node as ts.KeywordTypeNode;
  if (isDoubleCast(type)) return "strict-typing/double-cast";
  if (!isValidatedInput(type, checker)) return "strict-typing/unknown";
  return undefined;
}
