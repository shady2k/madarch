import path from "node:path";
import ts from "typescript";
import type { SdkProgram } from "./sdk-contracts.ts";
import { collectGraph } from "./sdk-dom-graph.ts";
import { propagateRoots, type PackageRoots } from "./sdk-dom-provenance.ts";

export type { PackageRoots };

const isIntrinsicJsx = (node: ts.Node): boolean =>
  (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
  ts.isIdentifier(node.tagName) &&
  /^[a-z]/.test(node.tagName.text);

function unwrapExpr(expr: ts.Expression): ts.Expression {
  if (
    ts.isParenthesizedExpression(expr) ||
    ts.isNonNullExpression(expr) ||
    ts.isAsExpression(expr) ||
    ts.isSatisfiesExpression(expr)
  ) {
    return unwrapExpr(expr.expression);
  }
  return expr;
}

function varInitOf(sym: ts.Symbol): ts.Expression | undefined {
  const decl = sym.valueDeclaration;
  return decl && ts.isVariableDeclaration(decl) ? decl.initializer : undefined;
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

function isConfirmedOwnRef(
  raw: ts.Expression,
  checker: ts.TypeChecker,
  roots: PackageRoots,
  seen = new Set<ts.Symbol>(),
): boolean {
  const expr = unwrapExpr(raw);
  if (!ts.isIdentifier(expr)) return false;
  const sym = checker.getSymbolAtLocation(expr);
  if (!sym || seen.has(sym)) return false;
  if (roots.ownRefs.has(sym)) return true;
  seen.add(sym);
  const init = varInitOf(sym);
  return init ? isConfirmedOwnRef(init, checker, roots, seen) : false;
}

function isRootExprDirect(expr: ts.Expression, checker: ts.TypeChecker, roots: PackageRoots): boolean {
  if (ts.isPropertyAccessExpression(expr) && expr.name.text === "current") {
    return isConfirmedOwnRef(expr.expression, checker, roots);
  }
  return isIntrinsicEventCurrentTarget(expr, checker);
}

export function isConfirmedOwnRoot(
  raw: ts.Expression,
  checker: ts.TypeChecker,
  roots: PackageRoots,
  seen = new Set<ts.Symbol>(),
): boolean {
  const expr = unwrapExpr(raw);
  if (isRootExprDirect(expr, checker, roots)) return true;
  if (!ts.isIdentifier(expr)) return false;
  const sym = checker.getSymbolAtLocation(expr);
  if (!sym || seen.has(sym)) return false;
  if (roots.ownRootParams.has(sym)) return true;
  seen.add(sym);
  const init = varInitOf(sym);
  return init ? isConfirmedOwnRoot(init, checker, roots, seen) : false;
}

function isContainsCallOnVar(
  node: ts.Node,
  hitSym: ts.Symbol,
  checker: ts.TypeChecker,
  roots: PackageRoots,
  namesOf: (expr: ts.Expression) => { receiver: ts.Expression; names: readonly string[] } | undefined,
): boolean {
  if (!ts.isCallExpression(node)) return false;
  const info = namesOf(node.expression);
  if (!info || !info.names.includes("contains")) return false;
  const arg = node.arguments[0];
  if (!arg || !ts.isIdentifier(arg) || checker.getSymbolAtLocation(arg) !== hitSym) return false;
  return isConfirmedOwnRoot(info.receiver, checker, roots);
}

function enclosingBlock(node: ts.Node): ts.Node {
  let scope = node;
  while (!ts.isBlock(scope) && !ts.isFunctionLike(scope) && !ts.isSourceFile(scope)) scope = scope.parent;
  return scope;
}

function isDirectContainsArg(
  node: ts.CallExpression,
  checker: ts.TypeChecker,
  roots: PackageRoots,
  namesOf: (expr: ts.Expression) => { receiver: ts.Expression; names: readonly string[] } | undefined,
): boolean {
  if (!ts.isCallExpression(node.parent) || node.parent.arguments[0] !== node) return false;
  const info = namesOf(node.parent.expression);
  return Boolean(info?.names.includes("contains") && isConfirmedOwnRoot(info.receiver, checker, roots));
}

export function isClosestBounded(
  node: ts.CallExpression,
  checker: ts.TypeChecker,
  roots: PackageRoots,
  namesOf: (expr: ts.Expression) => { receiver: ts.Expression; names: readonly string[] } | undefined,
): boolean {
  if (isDirectContainsArg(node, checker, roots, namesOf)) return true;
  if (!ts.isVariableDeclaration(node.parent) || !ts.isIdentifier(node.parent.name)) return false;
  const hitSym = checker.getSymbolAtLocation(node.parent.name);
  if (!hitSym) return false;
  let found = false;
  const walk = (n: ts.Node): void => {
    if (found) return;
    if (isContainsCallOnVar(n, hitSym, checker, roots, namesOf)) found = true;
    else ts.forEachChild(n, walk);
  };
  walk(enclosingBlock(node.parent));
  return found;
}

function collectPublicExports(pkgDir: string, sdk: SdkProgram): Set<ts.Symbol> {
  const exported = new Set<ts.Symbol>();
  const indexSf = sdk.program.getSourceFile(path.resolve(sdk.root, `${pkgDir}src/index.ts`));
  const modSym = indexSf ? sdk.checker.getSymbolAtLocation(indexSf) : undefined;
  if (!modSym) return exported;
  for (const exp of sdk.checker.getExportsOfModule(modSym)) {
    const target = exp.flags & ts.SymbolFlags.Alias ? sdk.checker.getAliasedSymbol(exp) : exp;
    exported.add(target);
    exported.add(exp);
  }
  return exported;
}

export function collectPackageRoots(pkgDir: string, sdk: SdkProgram): PackageRoots {
  const files = sdk.pluginFiles
    .filter((f) => f.startsWith(pkgDir))
    .flatMap((f) => sdk.program.getSourceFile(path.resolve(sdk.root, f)) ?? []);
  const graph = collectGraph(files, sdk, collectPublicExports(pkgDir, sdk));
  return propagateRoots(graph, sdk.checker, isConfirmedOwnRef, isConfirmedOwnRoot);
}
