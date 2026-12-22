import ts from "typescript";
import { literalStrings, resolveSymbol, valueParts } from "./fill-values.ts";

type Origin = "extension" | "card";
type Inputs = Map<ts.Symbol, ts.Expression[][]>;
const contract = /\/packages\/contracts\/ui\/src\//;

export function contractOrigin(
  sf: ts.SourceFile,
  checker: ts.TypeChecker,
): {
  isContractField: (node: ts.Node, key: string) => boolean;
  contractLiterals: (node: ts.Node, key: string) => readonly string[];
} {
  const inputs: Inputs = new Map();
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      addInput(inputs, resolveSymbol(checker, node.expression), [...node.arguments]);
      collectCallbackInputs(checker, inputs, node);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  const trace: Trace = { checker, inputs };
  return {
    isContractField: (node, key) => {
      if (key === "kind" || key === "order") return originTypes(trace, node, "extension", new Set()) !== undefined;
      // These inputs describe a reusable card's links, text and rendered content.
      return (
        /\/plugins\/ui\/card\/src\//.test(sf.fileName) &&
        /^(?:path|description|content)$/.test(key) &&
        originTypes(trace, node, "card", new Set()) !== undefined
      );
    },
    contractLiterals: (node, key) => (key === "kind" ? contractOriginLiterals(trace, node, key) : []),
  };
}

function contractOriginLiterals(trace: Trace, node: ts.Node, key: string): readonly string[] {
  const types = originTypes(trace, node, "extension", new Set());
  if (!types?.length) return [];
  const sets = types.map((type) => propertyContractLiterals(trace.checker, type, key, node));
  if (sets.some((set) => !set.length)) return [];
  const [first] = sets;
  return first ? first.filter((value) => sets.every((set) => set.includes(value))) : [];
}

function propertyContractLiterals(
  checker: ts.TypeChecker,
  type: ts.Type,
  key: string,
  location: ts.Node,
): readonly string[] {
  const prop = type.getProperty(key);
  if (!prop?.declarations?.length) return [];
  if (!prop.declarations.every((decl) => contract.test(decl.getSourceFile().fileName))) return [];
  return literalStrings(checker.getTypeOfSymbolAtLocation(prop, location));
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
function originTypes(trace: Trace, node: ts.Node, kind: Origin, seen: Set<ts.Node>): ts.Type[] | undefined {
  if (!ts.isExpression(node) || seen.has(node)) return undefined;
  seen.add(node);
  if (ts.isPropertyAccessExpression(node) && contractMember(trace.checker, node, kind))
    return [trace.checker.getTypeAtLocation(node)];
  const parts = originParts(trace, node).filter(
    (part) => !ts.isObjectLiteralExpression(part) || part.properties.length,
  );
  return collectOriginTypes(trace, parts, kind, seen);
}
function collectOriginTypes(
  trace: Trace,
  parts: readonly ts.Expression[],
  kind: Origin,
  seen: Set<ts.Node>,
): ts.Type[] | undefined {
  if (!parts.length) return undefined;
  const collected: ts.Type[] = [];
  for (const part of parts) {
    const nested = originTypes(trace, part, kind, new Set(seen));
    if (!nested) return undefined;
    collected.push(...nested);
  }
  return collected;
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
