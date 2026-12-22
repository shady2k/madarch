import ts from "typescript";

type SetupParameter = (parameter: ts.ParameterDeclaration) => boolean;

function aliasSource(checker: ts.TypeChecker, expression: ts.Expression): ts.Expression {
  const seen = new Set<ts.Expression>();
  while (!seen.has(expression)) {
    seen.add(expression);
    if (ts.isParenthesizedExpression(expression)) {
      expression = expression.expression;
      continue;
    }
    const declaration = checker.getSymbolAtLocation(expression)?.valueDeclaration;
    if (!declaration || !ts.isVariableDeclaration(declaration) || !declaration.initializer) break;
    if (!(declaration.parent.flags & ts.NodeFlags.Const)) break;
    expression = declaration.initializer;
  }
  return expression;
}

function propertyName(checker: ts.TypeChecker, node: ts.Node): string | undefined {
  if (ts.isIdentifier(node) || ts.isStringLiteral(node)) return node.text;
  const key = checker.getTypeAtLocation(node);
  return key.isStringLiteral() ? key.value : undefined;
}

function setupReceiver(checker: ts.TypeChecker, receiver: ts.Expression, isSetup: SetupParameter): boolean {
  const declaration = checker.getSymbolAtLocation(aliasSource(checker, receiver))?.valueDeclaration;
  if (!declaration || !ts.isParameter(declaration)) return false;
  return isSetup(declaration) && Boolean(checker.getTypeAtLocation(declaration).flags & ts.TypeFlags.Any);
}

function bindingFromSetup(
  checker: ts.TypeChecker,
  binding: ts.BindingElement,
  name: string,
  isSetup: SetupParameter,
): boolean {
  if (!ts.isObjectBindingPattern(binding.parent) || binding.dotDotDotToken) return false;
  const key = binding.propertyName ?? binding.name;
  if (propertyName(checker, ts.isComputedPropertyName(key) ? key.expression : key) !== name) return false;
  return setupBindingOwner(checker, binding.parent.parent, binding, isSetup);
}

function setupBindingOwner(
  checker: ts.TypeChecker,
  owner: ts.Node,
  binding: ts.BindingElement,
  isSetup: SetupParameter,
): boolean {
  if ((checker.getTypeAtLocation(binding).flags & ts.TypeFlags.Any) === 0) return false;
  if (ts.isParameter(owner)) return isSetup(owner);
  return ts.isVariableDeclaration(owner) && !!owner.initializer && setupReceiver(checker, owner.initializer, isSetup);
}

function accessName(checker: ts.TypeChecker, expression: ts.ElementAccessExpression): string | undefined {
  const key = checker.getTypeAtLocation(expression.argumentExpression);
  return key.isStringLiteral() ? key.value : undefined;
}

function signatureFrom(signature: ts.Signature | undefined, method: ts.Symbol): boolean {
  const declaration = signature?.declaration;
  return declaration !== undefined && Boolean(method.declarations?.includes(declaration));
}

export function callsProvide(
  checker: ts.TypeChecker,
  call: ts.CallExpression,
  method: ts.Symbol,
  isSetup: SetupParameter,
): boolean {
  if (signatureFrom(checker.getResolvedSignature(call), method)) return true;
  const source = aliasSource(checker, call.expression);
  return referencesMethod(checker, source, method) || fromUntypedSetup(checker, source, method.name, isSetup);
}

function fromUntypedSetup(
  checker: ts.TypeChecker,
  source: ts.Expression,
  name: string,
  isSetup: SetupParameter,
): boolean {
  if (ts.isPropertyAccessExpression(source))
    return source.name.text === name && setupReceiver(checker, source.expression, isSetup);
  if (ts.isElementAccessExpression(source))
    return accessName(checker, source) === name && setupReceiver(checker, source.expression, isSetup);
  const binding = checker.getSymbolAtLocation(source)?.valueDeclaration;
  return !!binding && ts.isBindingElement(binding) && bindingFromSetup(checker, binding, name, isSetup);
}

function referencesMethod(checker: ts.TypeChecker, source: ts.Expression, method: ts.Symbol): boolean {
  return (
    checker.getSymbolAtLocation(source) === method ||
    checker
      .getTypeAtLocation(source)
      .getCallSignatures()
      .some((signature) => signatureFrom(signature, method))
  );
}
