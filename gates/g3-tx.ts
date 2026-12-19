import ts from "typescript";
import * as P from "./policy.ts";
import * as S from "./scan.ts";
import type { Violation } from "./scan.ts";

type Tg = { isN: string | null; txN: string | null; beFn: string | null };
type BMap = Map<ts.Identifier, ts.Node>;
type BeCtx = { sf: ts.SourceFile; bind: BMap; be: Set<ts.Node>; beFn: string; out: Violation[] };

const isId = (n: ts.Node | undefined, s: string | null): n is ts.Identifier =>
  Boolean(n && s && ts.isIdentifier(n) && n.text === s);
const isCallOf = (n: ts.Node, s: string | null): n is ts.CallExpression =>
  ts.isCallExpression(n) && isId(n.expression, s);
const hasExp = (n: ts.Node): boolean =>
  ts.canHaveModifiers(n) && Boolean(ts.getModifiers(n)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword));
function findLocal(sf: ts.SourceFile, mod: string, exp: string): string | null {
  for (const st of sf.statements.filter(ts.isImportDeclaration)) {
    if (!ts.isStringLiteral(st.moduleSpecifier) || st.moduleSpecifier.text !== mod) continue;
    const nb = st.importClause?.namedBindings;
    const el =
      nb && ts.isNamedImports(nb) ? nb.elements.find((e) => (e.propertyName ?? e.name).text === exp) : undefined;
    if (el) return el.name.text;
  }
  return null;
}
function addBind(b: ts.BindingName, sc: Map<string, ts.Node>): void {
  if (ts.isIdentifier(b)) sc.set(b.text, b);
  else for (const e of b.elements) if (ts.isBindingElement(e)) addBind(e.name, sc);
}
function addStmts(stmts: ts.NodeArray<ts.Statement>, sc: Map<string, ts.Node>): void {
  for (const st of stmts) {
    if (ts.isVariableStatement(st)) for (const d of st.declarationList.declarations) addBind(d.name, sc);
    else if ((ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) && st.name) sc.set(st.name.text, st.name);
  }
}
const isScope = (n: ts.Node): boolean =>
  ts.isSourceFile(n) || ts.isBlock(n) || ts.isFunctionLike(n) || ts.isCatchClause(n);
function enterScope(n: ts.Node, p: Map<string, ts.Node>): Map<string, ts.Node> {
  if (!isScope(n)) return p;
  const sc = new Map(p);
  if (ts.isFunctionLike(n)) for (const pm of n.parameters) addBind(pm.name, sc);
  else if (ts.isCatchClause(n) && n.variableDeclaration) addBind(n.variableDeclaration.name, sc);
  else addStmts((n as ts.Block | ts.SourceFile).statements, sc);
  return sc;
}
function buildBindings(sf: ts.SourceFile): BMap {
  const map: BMap = new Map();
  const walk = (n: ts.Node, p: Map<string, ts.Node>): void => {
    const sc = enterScope(n, p);
    if (ts.isIdentifier(n) && sc.has(n.text)) map.set(n, sc.get(n.text) ?? n);
    ts.forEachChild(n, (c) => {
      walk(c, sc);
    });
  };
  walk(sf, new Map());
  return map;
}
const unwrap = (e: ts.Expression): ts.Expression =>
  ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e) || ts.isSatisfiesExpression(e)
    ? unwrap(e.expression)
    : e;
const isBeProp = (p: ts.ObjectLiteralElementLike, c: BeCtx): boolean =>
  ts.isShorthandPropertyAssignment(p)
    ? c.be.has(c.bind.get(p.name) ?? p.name)
    : ts.isPropertyAssignment(p) && isBeExpr(p.initializer, c);
function isBeExpr(e: ts.Expression, c: BeCtx): boolean {
  const u = unwrap(e);
  if (isCallOf(u, c.beFn)) return true;
  if (ts.isIdentifier(u)) return c.be.has(c.bind.get(u) ?? u);
  if (ts.isArrayLiteralExpression(u)) return u.elements.some((x) => isBeExpr(x, c));
  return ts.isObjectLiteralExpression(u) && u.properties.some((p) => isBeProp(p, c));
}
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
function checkBackendExports(c: BeCtx): void {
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
const guardTx = (n: ts.Node, tg: Tg): ts.Identifier | null =>
  isCallOf(n, tg.isN) && n.arguments[0] && ts.isIdentifier(n.arguments[0]) && isId(n.arguments[1], tg.txN)
    ? n.arguments[0]
    : null;
const typedTx = (n: ts.Node, txN: string | null): ts.Identifier | null => {
  if (!txN || !(ts.isParameter(n) || ts.isVariableDeclaration(n)) || !ts.isIdentifier(n.name)) return null;
  return n.type && ts.isTypeReferenceNode(n.type) && isId(n.type.typeName, txN) ? n.name : null;
};
const isAllowedTx = (n: ts.Identifier, tg: Tg): boolean => {
  const p = n.parent;
  const skip =
    (ts.isPropertyAccessExpression(p) ||
      ts.isPropertyAssignment(p) ||
      ts.isParameter(p) ||
      ts.isVariableDeclaration(p)) &&
    p.name === n;
  return skip || guardTx(p, tg) === n || (isCallOf(p, tg.beFn) && p.arguments[0] === n);
};
const isBeVar = (n: ts.Node, c: BeCtx): n is ts.VariableDeclaration & { name: ts.Identifier } =>
  ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && Boolean(n.initializer && isBeExpr(n.initializer, c));
export function checkTxBoundary(sf: ts.SourceFile, out: Violation[]): void {
  const tg: Tg = {
    isN: findLocal(sf, "drizzle-orm", "is"),
    txN: findLocal(sf, "drizzle-orm/pg-core", "PgTransaction"),
    beFn: findLocal(sf, P.TG_BACKEND_SPEC, "createPostgresTransactionBackend"),
  };
  if (!tg.txN && !tg.beFn) return;
  const [bind, txDecls, be] = [buildBindings(sf), new Set<ts.Node>(), new Set<ts.Node>()];
  const beCtx: BeCtx | null = tg.beFn ? { sf, bind, be, beFn: tg.beFn, out } : null;
  const collect = (n: ts.Node): void => {
    const id = guardTx(n, tg) ?? typedTx(n, tg.txN);
    if (id) txDecls.add(bind.get(id) ?? id);
    if (beCtx && isBeVar(n, beCtx)) be.add(n.name);
    ts.forEachChild(n, collect);
  };
  collect(sf);
  if (beCtx) checkBackendExports(beCtx);
  const walk = (n: ts.Node): void => {
    if (ts.isIdentifier(n) && !isAllowedTx(n, tg) && txDecls.has(bind.get(n) ?? n)) {
      const p = n.parent;
      const dir = (ts.isPropertyAccessExpression(p) || ts.isElementAccessExpression(p)) && p.expression === n;
      S.add(
        out,
        dir ? "G3/no-tx-direct-call" : "G3/no-backend-leak",
        sf.fileName,
        S.lineOf(sf, n.getStart(sf)),
        n.text,
      );
    }
    ts.forEachChild(n, walk);
  };
  if (txDecls.size > 0) walk(sf);
}
