import ts from "typescript";
import * as S from "./scan.ts";
import type { Violation } from "./scan.ts";

export type BeCtx = { sf: ts.SourceFile; ch: ts.TypeChecker; be: Set<ts.Symbol>; beSym: ts.Symbol; out: Violation[] };

export const unwrap = (e: ts.Expression): ts.Expression =>
  ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e) || ts.isSatisfiesExpression(e)
    ? unwrap(e.expression)
    : e;
export const symOf = (ch: ts.TypeChecker, n: ts.Node | undefined): ts.Symbol | undefined => {
  if (!n) return undefined;
  return ts.isIdentifier(n) && ts.isShorthandPropertyAssignment(n.parent) && n.parent.name === n
    ? ch.getShorthandAssignmentValueSymbol(n.parent)
    : ch.getSymbolAtLocation(n);
};
export const isSym = (ch: ts.TypeChecker, n: ts.Node | undefined, s: ts.Symbol | undefined): boolean =>
  Boolean(s && n && symOf(ch, ts.isExpression(n) ? unwrap(n) : n) === s);
export const isCallOf = (n: ts.Node, ch: ts.TypeChecker, s: ts.Symbol | undefined): n is ts.CallExpression =>
  ts.isCallExpression(n) && isSym(ch, n.expression, s);
const hasSym = (set: Set<ts.Symbol>, s: ts.Symbol | undefined): boolean => Boolean(s && set.has(s));
const hasExp = (n: ts.Node): boolean =>
  ts.canHaveModifiers(n) && Boolean(ts.getModifiers(n)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword));
const isBeProp = (p: ts.ObjectLiteralElementLike, c: BeCtx): boolean =>
  ts.isShorthandPropertyAssignment(p)
    ? hasSym(c.be, c.ch.getShorthandAssignmentValueSymbol(p))
    : ts.isPropertyAssignment(p)
      ? isBeExpr(p.initializer, c)
      : ts.isSpreadAssignment(p) && isBeExpr(p.expression, c);
function isBeExpr(e: ts.Expression, c: BeCtx): boolean {
  const u = unwrap(e);
  if (ts.isSpreadElement(u)) return isBeExpr(u.expression, c);
  if (isCallOf(u, c.ch, c.beSym)) return true;
  if (ts.isIdentifier(u)) return hasSym(c.be, c.ch.getSymbolAtLocation(u));
  if (ts.isArrayLiteralExpression(u)) return u.elements.some((x) => isBeExpr(x, c));
  return ts.isObjectLiteralExpression(u) && u.properties.some((p) => isBeProp(p, c));
}
export function trackBeVar(n: ts.Node, c: BeCtx): void {
  if (!ts.isVariableDeclaration(n) || !ts.isIdentifier(n.name) || !n.initializer || !isBeExpr(n.initializer, c)) return;
  const s = c.ch.getSymbolAtLocation(n.name);
  if (s) c.be.add(s);
}
const leak = (c: BeCtx, at: ts.Node, msg = c.beSym.name): void => {
  S.add(c.out, "G3/no-backend-leak", c.sf.fileName, S.lineOf(c.sf, at.getStart(c.sf)), msg);
};
function checkFnRet(fn: ts.FunctionLikeDeclaration, c: BeCtx): void {
  if (!fn.body) return;
  if (!ts.isBlock(fn.body)) {
    if (isBeExpr(fn.body, c)) leak(c, fn.body);
    return;
  }
  const walk = (n: ts.Node): void => {
    if (ts.isFunctionLike(n)) return;
    if (ts.isReturnStatement(n) && n.expression && isBeExpr(n.expression, c)) leak(c, n);
    ts.forEachChild(n, walk);
  };
  ts.forEachChild(fn.body, walk);
}
function checkNamedExp(st: ts.ExportDeclaration, c: BeCtx, exp: Set<ts.Symbol>): void {
  if (!st.exportClause || !ts.isNamedExports(st.exportClause)) return;
  for (const el of st.exportClause.elements) {
    const b = c.ch.getExportSpecifierLocalTargetSymbol(el);
    if (!b) continue;
    exp.add(b);
    if (c.be.has(b)) leak(c, el, (el.propertyName ?? el.name).text);
  }
}
function checkDefExp(st: ts.ExportAssignment, c: BeCtx, exp: Set<ts.Symbol>): void {
  const u = unwrap(st.expression);
  if (isBeExpr(u, c)) leak(c, u);
  else if (ts.isIdentifier(u)) {
    const s = c.ch.getSymbolAtLocation(u);
    if (s) exp.add(s);
  } else if (ts.isFunctionLike(u)) checkFnRet(u, c);
}
function checkExpDecl(d: ts.VariableDeclaration, isExp: boolean, c: BeCtx, exp: Set<ts.Symbol>): void {
  if (!ts.isIdentifier(d.name) || !d.initializer) return;
  if (!isExp && !hasSym(exp, c.ch.getSymbolAtLocation(d.name))) return;
  if (isExp && isBeExpr(d.initializer, c)) leak(c, d);
  const u = unwrap(d.initializer);
  if (ts.isFunctionLike(u)) checkFnRet(u, c);
}
const isExpFn = (st: ts.Statement, ch: ts.TypeChecker, exp: Set<ts.Symbol>): st is ts.FunctionDeclaration =>
  ts.isFunctionDeclaration(st) && (hasExp(st) || hasSym(exp, st.name && ch.getSymbolAtLocation(st.name)));
export function checkBackendExports(c: BeCtx): void {
  const exp = new Set<ts.Symbol>();
  for (const st of c.sf.statements) {
    if (ts.isExportDeclaration(st)) checkNamedExp(st, c, exp);
    else if (ts.isExportAssignment(st)) checkDefExp(st, c, exp);
  }
  for (const st of c.sf.statements) {
    if (isExpFn(st, c.ch, exp)) checkFnRet(st, c);
    else if (ts.isVariableStatement(st))
      for (const d of st.declarationList.declarations) checkExpDecl(d, hasExp(st), c, exp);
  }
}
