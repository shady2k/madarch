import ts from "typescript";
import type { SdkProgram } from "./sdk-contracts.ts";
import {
  recordHookBinding,
  recordReturnedProps,
  symAt,
  type CallSite,
  type ParamTarget,
  type RootGraph,
} from "./sdk-dom-provenance.ts";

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
  return expr && ts.isIdentifier(expr) ? symAt(expr, checker) : undefined;
}

function pushBindingTargets(
  pattern: ts.ObjectBindingPattern,
  index: number,
  checker: ts.TypeChecker,
  out: ParamTarget[],
) {
  for (const el of pattern.elements) {
    if (!ts.isIdentifier(el.name)) continue;
    const prop = el.propertyName && ts.isIdentifier(el.propertyName) ? el.propertyName.text : el.name.text;
    const sym = symAt(el.name, checker);
    if (sym) out.push({ sym, kind: "prop", index, prop });
  }
}

function extractParamTargets(fn: ts.FunctionLikeDeclaration, checker: ts.TypeChecker): ParamTarget[] {
  const out: ParamTarget[] = [];
  fn.parameters.forEach((p, index) => {
    if (ts.isIdentifier(p.name)) {
      const sym = symAt(p.name, checker);
      if (sym) out.push({ sym, kind: "pos", index, prop: "" });
    } else if (ts.isObjectBindingPattern(p.name)) {
      pushBindingTargets(p.name, index, checker, out);
    }
  });
  return out;
}

function addCallSite(sym: ts.Symbol | undefined, site: CallSite, g: RootGraph): void {
  if (!sym) return;
  const list = g.calls.get(sym) ?? [];
  list.push(site);
  g.calls.set(sym, list);
}

function jsxNamedArgs(node: ts.JsxOpeningLikeElement): Map<string, ts.Expression> {
  const named = new Map<string, ts.Expression>();
  for (const p of node.attributes.properties) {
    if (ts.isJsxAttribute(p) && ts.isIdentifier(p.name) && p.initializer && ts.isJsxExpression(p.initializer)) {
      if (p.initializer.expression) named.set(p.name.text, p.initializer.expression);
    }
  }
  return named;
}

function registerFn(sym: ts.Symbol, fn: ts.FunctionLikeDeclaration, checker: ts.TypeChecker, g: RootGraph): void {
  g.fns.set(sym, extractParamTargets(fn, checker));
  recordReturnedProps(fn, sym, g, checker);
}

function visitNamedVar(s: ts.Symbol, init: ts.Expression, sdk: SdkProgram, g: RootGraph): void {
  if (isRefInit(init)) g.refs.add(s);
  if (ts.isCallExpression(init) && sdk.isSdkComponentCall(init)) g.compVars.add(s);
  if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) registerFn(s, init, sdk.checker, g);
}

function visitVarDecl(node: ts.VariableDeclaration, sdk: SdkProgram, g: RootGraph): void {
  if (!ts.isIdentifier(node.name)) {
    recordHookBinding(node, sdk.checker, g);
    return;
  }
  const s = symAt(node.name, sdk.checker);
  if (s && node.initializer) visitNamedVar(s, node.initializer, sdk, g);
}

function visitJsxNode(node: ts.JsxOpeningLikeElement, checker: ts.TypeChecker, g: RootGraph): void {
  if (isIntrinsicJsx(node)) {
    const refSym = refAttrSymbol(node, checker);
    if (refSym) g.ownRefs.add(refSym);
  } else if (ts.isIdentifier(node.tagName)) {
    addCallSite(symAt(node.tagName, checker), { positional: [], named: jsxNamedArgs(node) }, g);
  }
}

function visitFnDecl(node: ts.FunctionDeclaration, checker: ts.TypeChecker, g: RootGraph): void {
  const s = node.name ? symAt(node.name, checker) : undefined;
  if (s) registerFn(s, node, checker, g);
}

function visitNode(node: ts.Node, sdk: SdkProgram, g: RootGraph): void {
  if (ts.isFunctionDeclaration(node)) visitFnDecl(node, sdk.checker, g);
  else if (ts.isVariableDeclaration(node)) visitVarDecl(node, sdk, g);
  else if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
    addCallSite(symAt(node.expression, sdk.checker), { positional: node.arguments, named: new Map() }, g);
  } else if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) visitJsxNode(node, sdk.checker, g);
}

function isDeclOrImportParent(p: ts.Node): boolean {
  return (
    ts.isFunctionDeclaration(p) ||
    ts.isVariableDeclaration(p) ||
    ts.isImportSpecifier(p) ||
    ts.isExportSpecifier(p) ||
    ts.isImportClause(p)
  );
}

function isCallOrTagId(node: ts.Identifier): boolean {
  const p = node.parent;
  if (ts.isCallExpression(p) && p.expression === node) return true;
  return (
    (ts.isJsxOpeningElement(p) || ts.isJsxSelfClosingElement(p) || ts.isJsxClosingElement(p)) && p.tagName === node
  );
}

function markEscaped(files: readonly ts.SourceFile[], checker: ts.TypeChecker, g: RootGraph): void {
  const walk = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && !isDeclOrImportParent(node.parent) && !isCallOrTagId(node)) {
      const s = symAt(node, checker);
      if (s && g.fns.has(s)) g.escaped.add(s);
    }
    ts.forEachChild(node, walk);
  };
  for (const sf of files) walk(sf);
}

export function collectGraph(files: readonly ts.SourceFile[], sdk: SdkProgram, exported: ReadonlySet<ts.Symbol>) {
  const g: RootGraph = {
    refs: new Set(),
    ownRefs: new Set(),
    ownRootParams: new Set(),
    compVars: new Set(),
    exported,
    escaped: new Set(),
    fns: new Map(),
    calls: new Map(),
    hookReturns: new Map(),
    hookBindings: [],
  };
  const walk = (node: ts.Node): void => {
    visitNode(node, sdk, g);
    ts.forEachChild(node, walk);
  };
  for (const sf of files) walk(sf);
  markEscaped(files, sdk.checker, g);
  return g;
}
