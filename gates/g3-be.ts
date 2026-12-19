import ts from "typescript";
import * as S from "./scan.ts";
import type { Violation } from "./scan.ts";

export type BMap = Map<ts.Identifier, ts.Node>;
export type BeCtx = { sf: ts.SourceFile; bind: BMap; be: Set<ts.Node>; beFn: string; out: Violation[] };

export const isId = (n: ts.Node | undefined, s: string | null): n is ts.Identifier =>
  Boolean(n && s && ts.isIdentifier(n) && n.text === s);
export const isCallOf = (n: ts.Node, s: string | null): n is ts.CallExpression =>
  ts.isCallExpression(n) && isId(n.expression, s);
export const unwrap = (e: ts.Expression): ts.Expression =>
  ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e) || ts.isSatisfiesExpression(e)
    ? unwrap(e.expression)
    : e;
const hasExp = (n: ts.Node): boolean =>
  ts.canHaveModifiers(n) && Boolean(ts.getModifiers(n)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword));
const isBeProp = (p: ts.ObjectLiteralElementLike, c: BeCtx): boolean =>
  ts.isShorthandPropertyAssignment(p)
    ? c.be.has(c.bind.get(p.name) ?? p.name)
    : ts.isPropertyAssignment(p)
      ? isBeExpr(p.initializer, c)
      : ts.isSpreadAssignment(p) && isBeExpr(p.expression, c);
function isBeExpr(e: ts.Expression, c: BeCtx): boolean {
  const u = unwrap(e);
  if (ts.isSpreadElement(u)) return isBeExpr(u.expression, c);
  if (isCallOf(u, c.beFn)) return true;
  if (ts.isIdentifier(u)) return c.be.has(c.bind.get(u) ?? u);
  if (ts.isArrayLiteralExpression(u)) return u.elements.some((x) => isBeExpr(x, c));
  return ts.isObjectLiteralExpression(u) && u.properties.some((p) => isBeProp(p, c));
}
export const isBeVar = (n: ts.Node, c: BeCtx): n is ts.VariableDeclaration & { name: ts.Identifier } =>
  ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && Boolean(n.initializer && isBeExpr(n.initializer, c));
const leak = (c: BeCtx, at: ts.Node, msg = c.beFn): void => {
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
function checkNamedExp(st: ts.ExportDeclaration, c: BeCtx, exp: Set<ts.Node>): void {
  if (!st.exportClause || !ts.isNamedExports(st.exportClause)) return;
  for (const el of st.exportClause.elements) {
    const ref = el.propertyName ?? el.name;
    const b = ts.isIdentifier(ref) ? c.bind.get(ref) : undefined;
    if (!b) continue;
    exp.add(b);
    if (c.be.has(b)) leak(c, el, ref.text);
  }
}
function checkDefExp(st: ts.ExportAssignment, c: BeCtx, exp: Set<ts.Node>): void {
  const u = unwrap(st.expression);
  if (isBeExpr(u, c)) leak(c, u);
  else if (ts.isIdentifier(u) && c.bind.has(u)) exp.add(c.bind.get(u) ?? u);
  else if (ts.isFunctionLike(u)) checkFnRet(u, c);
}
function checkExpDecl(d: ts.VariableDeclaration, isExp: boolean, c: BeCtx, exp: Set<ts.Node>): void {
  if (!ts.isIdentifier(d.name) || !d.initializer || (!isExp && !exp.has(d.name))) return;
  if (isExp && isBeExpr(d.initializer, c)) leak(c, d);
  const u = unwrap(d.initializer);
  if (ts.isFunctionLike(u)) checkFnRet(u, c);
}
const isExpFn = (st: ts.Statement, exp: Set<ts.Node>): st is ts.FunctionDeclaration =>
  ts.isFunctionDeclaration(st) && (hasExp(st) || Boolean(st.name && exp.has(st.name)));
export function checkBackendExports(c: BeCtx): void {
  const exp = new Set<ts.Node>();
  for (const st of c.sf.statements) {
    if (ts.isExportDeclaration(st)) checkNamedExp(st, c, exp);
    else if (ts.isExportAssignment(st)) checkDefExp(st, c, exp);
  }
  for (const st of c.sf.statements) {
    if (isExpFn(st, exp)) checkFnRet(st, c);
    else if (ts.isVariableStatement(st))
      for (const d of st.declarationList.declarations) checkExpDecl(d, hasExp(st), c, exp);
  }
}
