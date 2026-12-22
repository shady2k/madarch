import ts from "typescript";
import { literalStrings, propertyName, resolveSymbol, valueParts } from "./fill-values.ts";

type Origin = "extension" | "card";
import { expressionTree } from "./ui-ownership-data.ts";
type Inputs = Map<ts.Symbol, ts.Expression[][]>;
const contract = /\/packages\/contracts\/ui\/src\//;

export function contractFieldFilter(
  sf: ts.SourceFile,
  checker: ts.TypeChecker,
): (node: ts.Node, key: string) => boolean {
  const inputs: Inputs = new Map();
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      addInput(inputs, resolveSymbol(checker, node.expression), [...node.arguments]);
      collectCallbackInputs(checker, inputs, node);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return (node, key) => {
    if (key === "kind" || key === "order") return origin({ checker, inputs }, node, "extension", new Set());
    // These inputs describe a reusable card's links, text and rendered content.
    return (
      /\/plugins\/ui\/card\/src\//.test(sf.fileName) &&
      /^(?:path|description|content)$/.test(key) &&
      origin({ checker, inputs }, node, "card", new Set())
    );
  };
}

function addInput(inputs: Inputs, symbol: ts.Symbol | undefined, args: ts.Expression[]): void {
  if (!symbol) return undefined;
  const sites = inputs.get(symbol) ?? [];
  sites.push(args);
  inputs.set(symbol, sites);
}

function collectCallbackInputs(checker: ts.TypeChecker, inputs: Inputs, call: ts.CallExpression): void {
  const fn = resolveSymbol(checker, call.expression)?.valueDeclaration;
  if (!fn || !ts.isFunctionDeclaration(fn) || !fn.body) return undefined;
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const parameter = mapCallback(checker, node);
      const arg = parameter && call.arguments[fn.parameters.indexOf(parameter)];
      if (arg && ts.isPropertyAccessExpression(node.expression))
        addInput(inputs, resolveSymbol(checker, arg), [node.expression.expression]);
    }
    ts.forEachChild(node, visit);
  };
  if (call.arguments.some((arg) => checker.getTypeAtLocation(arg).getCallSignatures().length > 0)) visit(fn.body);
}

function mapCallback(checker: ts.TypeChecker, node: ts.CallExpression): ts.ParameterDeclaration | undefined {
  if (!ts.isPropertyAccessExpression(node.expression) || node.expression.name.text !== "map") return undefined;
  const callback = node.arguments[0];
  const declaration = callback && resolveSymbol(checker, callback)?.valueDeclaration;
  if (declaration && ts.isParameter(declaration)) return declaration;
  return undefined;
}

type Trace = { checker: ts.TypeChecker; inputs: Inputs };
function contractMember(checker: ts.TypeChecker, node: ts.PropertyAccessExpression, kind: Origin): boolean {
  return (
    checker.getSymbolAtLocation(node.name)?.declarations?.some((decl) => {
      if (!contract.test(decl.getSourceFile().fileName)) return false;
      if (kind === "extension") return node.name.text === "extension";
      return (
        /^(?:props|data)$/.test(node.name.text) &&
        ts.isInterfaceDeclaration(decl.parent) &&
        decl.parent.name.text === "UiComponentContext"
      );
    }) ?? false
  );
}
function origin(trace: Trace, node: ts.Node, kind: Origin, seen: Set<ts.Node>): boolean {
  if (!ts.isExpression(node) || seen.has(node)) return false;
  seen.add(node);
  if (ts.isPropertyAccessExpression(node) && contractMember(trace.checker, node, kind)) return true;
  const parts = originParts(trace, node).filter(
    (part) => !ts.isObjectLiteralExpression(part) || part.properties.length,
  );
  return parts.length > 0 && parts.every((part) => origin(trace, part, kind, new Set(seen)));
}
function originParts(trace: Trace, node: ts.Expression): readonly ts.Expression[] {
  if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) return [node.expression];
  if (isCoalesce(node)) return [node.left, node.right];
  if (ts.isCallExpression(node)) return callParts(trace, node);
  const declaration = resolveSymbol(trace.checker, node)?.valueDeclaration;
  if (declaration && ts.isParameter(declaration)) return parameterParts(trace, declaration);
  return valueParts(trace.checker, node);
}
const isCoalesce = (node: ts.Expression): node is ts.BinaryExpression =>
  ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken;

function callParts(trace: Trace, node: ts.CallExpression): readonly ts.Expression[] {
  const declaration = resolveSymbol(trace.checker, node.expression)?.valueDeclaration;
  if (!declaration) return [];
  if (normalizesRecord(node.expression, declaration.getSourceFile())) return node.arguments;
  const value = directReturn(declaration);
  return value ? [value] : [];
}
function directReturn(declaration: ts.Declaration): ts.Expression | undefined {
  if (!ts.isFunctionDeclaration(declaration)) return undefined;
  const statement = declaration.body?.statements[0];
  if (statement && ts.isReturnStatement(statement)) return statement.expression;
  return undefined;
}
function normalizesRecord(callee: ts.Expression, file: ts.SourceFile): boolean {
  switch (callee.getText()) {
    case "Object":
      return file.hasNoDefaultLib;
    case "record":
      return contract.test(file.fileName);
    default:
      return false;
  }
}
function parameterParts(trace: Trace, declaration: ts.ParameterDeclaration): readonly ts.Expression[] {
  const fn = declaration.parent;
  if (
    !ts.isFunctionDeclaration(fn) ||
    !fn.name ||
    fn.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)
  )
    return [];
  const symbol = resolveSymbol(trace.checker, fn.name);
  if (!symbol) return [];
  const index = fn.parameters.indexOf(declaration);
  const sites = trace.inputs.get(symbol) ?? [];
  return sites.map((args) => args[index] ?? declaration.name).filter(ts.isExpression);
}

export function isUiSlot(checker: ts.TypeChecker, expression: ts.Expression, value: string): boolean {
  return [...expressionTree(checker, expression)].some((source) => {
    const property = slotProperty(checker, source);
    if (!property) return false;
    return (
      property.declarations?.some(
        (decl) =>
          slotDeclaration(checker, decl) &&
          literalStrings(checker.getTypeOfSymbolAtLocation(property, decl)).includes(value),
      ) ?? false
    );
  });
}
function slotProperty(checker: ts.TypeChecker, node: ts.Expression): ts.Symbol | undefined {
  if (ts.isPropertyAccessExpression(node) && node.name.text === "slot") return checker.getSymbolAtLocation(node.name);
  const binding = resolveSymbol(checker, node)?.valueDeclaration;
  if (!binding || !ts.isBindingElement(binding)) return undefined;
  return boundSlot(checker, binding);
}
function boundSlot(checker: ts.TypeChecker, binding: ts.BindingElement): ts.Symbol | undefined {
  if (!ts.isObjectBindingPattern(binding.parent)) return undefined;
  const key = binding.propertyName ? propertyName(checker, binding.propertyName) : binding.name.getText();
  if (key === "slot") return checker.getTypeAtLocation(binding.parent).getProperty(key);
  return undefined;
}
function slotDeclaration(checker: ts.TypeChecker, declaration: ts.Declaration): boolean {
  if (contract.test(declaration.getSourceFile().fileName)) return true;
  if (!ts.isPropertySignature(declaration) || !declaration.type) return false;
  const object = indexedSlotOwner(declaration.type);
  if (!object) return false;
  const slot = checker.getTypeAtLocation(object).getProperty("slot");
  return slot?.declarations?.some((decl) => contract.test(decl.getSourceFile().fileName)) ?? false;
}
function indexedSlotOwner(type: ts.TypeNode): ts.TypeNode | undefined {
  if (!ts.isIndexedAccessTypeNode(type) || !ts.isLiteralTypeNode(type.indexType)) return undefined;
  const index = type.indexType.literal;
  if (ts.isStringLiteral(index) && index.text === "slot") return type.objectType;
  return undefined;
}
