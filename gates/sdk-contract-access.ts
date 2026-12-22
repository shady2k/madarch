import ts from "typescript";
import { add, lineOf, type Violation } from "./scan.ts";
import type { ContractSymbol, SdkProgram } from "./sdk-contracts.ts";

const propOf = (n: ts.PropertyAccessExpression | ts.ElementAccessExpression): string | undefined =>
  ts.isPropertyAccessExpression(n)
    ? n.name.text
    : ts.isStringLiteralLike(n.argumentExpression)
      ? n.argumentExpression.text
      : undefined;

function checkOriginProp(
  node: ts.PropertyAccessExpression | ts.ElementAccessExpression,
  prop: string,
  origin: ContractSymbol,
  sf: ts.SourceFile,
  file: string,
  sdk: SdkProgram,
  out: Violation[],
): void {
  const line = lineOf(sf, node.getStart(sf));
  if (prop.startsWith("_")) {
    add(out, "sdk/no-private-contract-prop", file, line, `private .${prop} forbidden on ${origin.key}`);
    return;
  }
  const info = sdk.typeInfo(sdk.checker.getTypeAtLocation(node.expression));
  if (!info.open && !info.members.has(prop)) {
    add(out, "sdk/no-private-contract-prop", file, line, `${prop} is not declared on ${origin.key}`);
  }
}

export function checkAccess(
  node: ts.PropertyAccessExpression | ts.ElementAccessExpression,
  sf: ts.SourceFile,
  file: string,
  sdk: SdkProgram,
  contractVars: ReadonlyMap<ts.Symbol, ContractSymbol>,
  out: Violation[],
): void {
  const prop = propOf(node);
  const sym = prop && ts.isIdentifier(node.expression) ? sdk.checker.getSymbolAtLocation(node.expression) : undefined;
  const origin = sym ? contractVars.get(sym) : undefined;
  if (prop && origin) checkOriginProp(node, prop, origin, sf, file, sdk, out);
}

function isPropsSpreadOf(el: ts.JsxOpeningLikeElement, nodeSym: ts.Symbol, checker: ts.TypeChecker): boolean {
  const attrs = el.attributes.properties;
  const first = attrs.length === 1 ? attrs[0] : undefined;
  if (!first || !ts.isJsxSpreadAttribute(first)) return false;
  const expr = first.expression;
  return (
    ts.isPropertyAccessExpression(expr) &&
    expr.name.text === "props" &&
    ts.isIdentifier(expr.expression) &&
    checker.getSymbolAtLocation(expr.expression) === nodeSym
  );
}

function allUsesAreNodeSpread(declName: ts.Identifier, nodeSym: ts.Symbol, checker: ts.TypeChecker): boolean {
  const viewSym = checker.getSymbolAtLocation(declName);
  let scope: ts.Node = declName.parent;
  while (!ts.isBlock(scope) && !ts.isFunctionLike(scope) && !ts.isSourceFile(scope)) scope = scope.parent;
  let [uses, ok] = [0, true];
  const visit = (cur: ts.Node): void => {
    if (!ok) return;
    if (ts.isIdentifier(cur) && cur !== declName && checker.getSymbolAtLocation(cur) === viewSym) {
      uses += 1;
      const p = cur.parent;
      const isTag = (ts.isJsxOpeningElement(p) || ts.isJsxSelfClosingElement(p)) && p.tagName === cur;
      ok = isTag && isPropsSpreadOf(p, nodeSym, checker);
      return;
    }
    ts.forEachChild(cur, visit);
  };
  visit(scope);
  return ok && uses > 0;
}

function constVarName(n: ts.CallExpression): ts.Identifier | undefined {
  const p = n.parent;
  if (!ts.isVariableDeclaration(p) || !ts.isIdentifier(p.name)) return undefined;
  return p.parent.flags & ts.NodeFlags.Const ? p.name : undefined;
}

function nodeComponentIdExpr(n: ts.CallExpression): ts.Identifier | undefined {
  if (n.typeArguments?.length || n.arguments.length !== 1) return undefined;
  const arg = n.arguments[0];
  if (!arg || !ts.isPropertyAccessExpression(arg) || arg.name.text !== "componentId") return undefined;
  return ts.isIdentifier(arg.expression) ? arg.expression : undefined;
}

export function isHostNodeDelegation(n: ts.CallExpression, file: string, sdk: SdkProgram): boolean {
  if (!file.startsWith("plugins/interface/web/")) return false;
  const [nodeExpr, declName] = [nodeComponentIdExpr(n), constVarName(n)];
  if (!nodeExpr || !declName) return false;
  const nodeSym = sdk.checker.getSymbolAtLocation(nodeExpr);
  const type = sdk.checker.getTypeAtLocation(nodeExpr);
  const cs = sdk.resolveContractSymbol(type.aliasSymbol ?? type.getSymbol());
  if (!nodeSym || cs?.key !== "@madarch/contract-ui::UiComponentNode") return false;
  return allUsesAreNodeSpread(declName, nodeSym, sdk.checker);
}
