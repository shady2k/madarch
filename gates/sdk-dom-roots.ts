import ts from "typescript";
import type { SdkProgram } from "./sdk-contracts.ts";

const REF_FACTORIES = new Set(["useRef", "createRef"]);

const isIntrinsicJsx = (node: ts.Node): boolean =>
  (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
  ts.isIdentifier(node.tagName) &&
  /^[a-z]/.test(node.tagName.text);

function isRefInit(expr: ts.Expression | undefined): boolean {
  if (!expr || !ts.isCallExpression(expr)) return false;
  const c = expr.expression;
  if (ts.isIdentifier(c)) return REF_FACTORIES.has(c.text);
  return ts.isPropertyAccessExpression(c) && REF_FACTORIES.has(c.name.text);
}

function refAttrSymbol(node: ts.JsxOpeningLikeElement, checker: ts.TypeChecker): ts.Symbol | undefined {
  const attr = node.attributes.properties.find(
    (p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && ts.isIdentifier(p.name) && p.name.text === "ref",
  );
  const expr = attr?.initializer && ts.isJsxExpression(attr.initializer) ? attr.initializer.expression : undefined;
  return expr && ts.isIdentifier(expr) ? checker.getSymbolAtLocation(expr) : undefined;
}

function recordDecl(node: ts.VariableDeclaration, sdk: SdkProgram, refs: Set<ts.Symbol>, comps: Set<ts.Symbol>): void {
  if (!ts.isIdentifier(node.name)) return;
  const sym = sdk.checker.getSymbolAtLocation(node.name);
  if (!sym) return;
  if (isRefInit(node.initializer)) refs.add(sym);
  if (node.initializer && ts.isCallExpression(node.initializer) && sdk.isSdkComponentCall(node.initializer)) {
    comps.add(sym);
  }
}

export function collectOwnRoots(sf: ts.SourceFile, sdk: SdkProgram) {
  const [refs, attached, compVars] = [new Set<ts.Symbol>(), new Set<ts.Symbol>(), new Set<ts.Symbol>()];
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node)) recordDecl(node, sdk, refs, compVars);
    if (isIntrinsicJsx(node)) {
      const sym = refAttrSymbol(node as ts.JsxOpeningLikeElement, sdk.checker);
      if (sym) attached.add(sym);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return { ownRefs: new Set([...refs].filter((s) => attached.has(s))), compVars };
}

function intrinsicEventOwner(fn: ts.Node): ts.Node | undefined {
  if (!ts.isArrowFunction(fn) && !ts.isFunctionExpression(fn)) return undefined;
  if (!ts.isJsxExpression(fn.parent) || !ts.isJsxAttribute(fn.parent.parent)) return undefined;
  return fn.parent.parent.parent.parent;
}

function isIntrinsicEventCurrentTarget(expr: ts.Expression, checker: ts.TypeChecker): boolean {
  if (!ts.isPropertyAccessExpression(expr) || expr.name.text !== "currentTarget") return false;
  if (!ts.isIdentifier(expr.expression)) return false;
  const param = checker.getSymbolAtLocation(expr.expression)?.valueDeclaration;
  const owner = param && ts.isParameter(param) ? intrinsicEventOwner(param.parent) : undefined;
  return Boolean(owner && isIntrinsicJsx(owner));
}

function unwrapExpr(expr: ts.Expression): ts.Expression {
  if (ts.isParenthesizedExpression(expr) || ts.isNonNullExpression(expr) || ts.isAsExpression(expr)) {
    return unwrapExpr(expr.expression);
  }
  return expr;
}

function isOwnRefCurrent(expr: ts.Expression, checker: ts.TypeChecker, ownRefs: ReadonlySet<ts.Symbol>): boolean {
  if (!ts.isPropertyAccessExpression(expr) || expr.name.text !== "current") return false;
  const sym = ts.isIdentifier(expr.expression) ? checker.getSymbolAtLocation(expr.expression) : undefined;
  return Boolean(sym && ownRefs.has(sym));
}

function varInitOf(sym: ts.Symbol): ts.Expression | undefined {
  const decl = sym.valueDeclaration;
  return decl && ts.isVariableDeclaration(decl) ? decl.initializer : undefined;
}

export function isConfirmedOwnRoot(
  raw: ts.Expression,
  checker: ts.TypeChecker,
  ownRefs: ReadonlySet<ts.Symbol>,
  seen = new Set<ts.Symbol>(),
): boolean {
  const expr = unwrapExpr(raw);
  if (isOwnRefCurrent(expr, checker, ownRefs) || isIntrinsicEventCurrentTarget(expr, checker)) return true;
  const sym = ts.isIdentifier(expr) ? checker.getSymbolAtLocation(expr) : undefined;
  if (!sym || seen.has(sym)) return false;
  seen.add(sym);
  const init = varInitOf(sym);
  return init ? isConfirmedOwnRoot(init, checker, ownRefs, seen) : false;
}
