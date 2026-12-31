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

function jsonParseName(node: ts.Node): ts.Identifier | undefined {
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
    outputs.every((signature) => !hasUnsafeType(checker.getReturnTypeOfSignature(signature))),
  );
}

function hasUnsafeType(type: ts.Type): boolean {
  return (
    Boolean(type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) ||
    (type.isUnionOrIntersection() && type.types.some(hasUnsafeType))
  );
}

function consumesWithSchema(node: ts.Node, checker: ts.TypeChecker): boolean {
  const call = node.parent;
  if (!ts.isCallExpression(call) || call.arguments[0] !== node || !ts.isPropertyAccessExpression(call.expression)) {
    return false;
  }
  const { expression, name } = call.expression;
  return name.text === "parse" && isZodSchema(expression, checker);
}

function isValidatedInput(node: ts.TypeNode, checker: ts.TypeChecker): boolean {
  let parent: ts.Node = node.parent;
  while (ts.isParenthesizedTypeNode(parent)) parent = parent.parent;
  if (isAssertion(parent)) {
    let raw: ts.Node = parent;
    while (ts.isParenthesizedExpression(raw.parent)) raw = raw.parent;
    return isJsonParse(unwrap(parent.expression), checker) && consumesWithSchema(raw, checker);
  }
  return ts.isVariableDeclaration(parent) && isImmediatelyReturned(parent, checker);
}

function isImmediatelyReturned(decl: ts.VariableDeclaration, checker: ts.TypeChecker): boolean {
  const { name, initializer } = decl;
  if (!initializer || !ts.isIdentifier(name) || !isJsonParse(unwrap(initializer), checker)) return false;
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
