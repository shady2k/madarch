import path from "node:path";
import ts from "typescript";
import { isClosestResultBounded, type NamesOf } from "./sdk-closest-guard.ts";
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

export const isClosestBounded = (
  node: ts.CallExpression,
  checker: ts.TypeChecker,
  roots: PackageRoots,
  namesOf: NamesOf,
): boolean => isClosestResultBounded(node, checker, namesOf, (expr) => isConfirmedOwnRoot(expr, checker, roots));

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
