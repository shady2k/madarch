import ts from "typescript";
import { type BMap, type BeCtx, checkBackendExports, isBeVar, isCallOf, isId, unwrap } from "./g3-be.ts";
import * as P from "./policy.ts";
import * as S from "./scan.ts";
import type { Violation } from "./scan.ts";

type Tg = { isN: string | null; txN: string | null; beFn: string | null };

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
const guardTx = (n: ts.Node, tg: Tg): ts.Identifier | null => {
  if (!isCallOf(n, tg.isN) || !n.arguments[0] || !isId(n.arguments[1], tg.txN)) return null;
  const a0 = unwrap(n.arguments[0]);
  return ts.isIdentifier(a0) ? a0 : null;
};
const typedTx = (n: ts.Node, txN: string | null): ts.Identifier | null => {
  if (!txN || !(ts.isParameter(n) || ts.isVariableDeclaration(n)) || !ts.isIdentifier(n.name)) return null;
  return n.type && ts.isTypeReferenceNode(n.type) && isId(n.type.typeName, txN) ? n.name : null;
};
const isPosGuard = (p: ts.Node, cur: ts.Node, tg: Tg, bind: BMap, decl: ts.Node): boolean => {
  if (!ts.isIfStatement(p) || p.thenStatement !== cur) return false;
  const g = guardTx(unwrap(p.expression), tg);
  return Boolean(g && (bind.get(g) ?? g) === decl);
};
const isNegGuard = (e: ts.Expression, tg: Tg, bind: BMap, decl: ts.Node): boolean => {
  const u = unwrap(e);
  if (!ts.isPrefixUnaryExpression(u) || u.operator !== ts.SyntaxKind.ExclamationToken) return false;
  const g = guardTx(unwrap(u.operand), tg);
  return Boolean(g && (bind.get(g) ?? g) === decl);
};
const exits = (s: ts.Statement): boolean => {
  const last = ts.isBlock(s) ? s.statements.at(-1) : undefined;
  return ts.isReturnStatement(s) || ts.isThrowStatement(s) || Boolean(last && exits(last));
};
const hasPriorExitGuard = (blk: ts.Block, cur: ts.Node, tg: Tg, bind: BMap, decl: ts.Node): boolean => {
  const idx = blk.statements.indexOf(cur as ts.Statement);
  return (
    idx > 0 &&
    blk.statements
      .slice(0, idx)
      .some((st) => ts.isIfStatement(st) && isNegGuard(st.expression, tg, bind, decl) && exits(st.thenStatement))
  );
};
const isGuardNode = (p: ts.Node, cur: ts.Node, tg: Tg, bind: BMap, decl: ts.Node): boolean =>
  isPosGuard(p, cur, tg, bind, decl) || (ts.isBlock(p) && hasPriorExitGuard(p, cur, tg, bind, decl));
const stopsWalk = (n: ts.Node | undefined): boolean => !n || ts.isFunctionLike(n) || ts.isSourceFile(n);
function isGuardedCall(call: ts.CallExpression, tg: Tg, bind: BMap): boolean {
  const a0 = call.arguments[0] ? unwrap(call.arguments[0]) : undefined;
  if (!a0 || !ts.isIdentifier(a0)) return false;
  const decl = bind.get(a0) ?? a0;
  for (let cur: ts.Node = call; !stopsWalk(cur.parent); cur = cur.parent) {
    if (isGuardNode(cur.parent, cur, tg, bind, decl)) return true;
  }
  return false;
}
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
function reportTxUse(n: ts.Identifier, sf: ts.SourceFile, out: Violation[]): void {
  const p = n.parent;
  const dir = (ts.isPropertyAccessExpression(p) || ts.isElementAccessExpression(p)) && p.expression === n;
  S.add(out, dir ? "G3/no-tx-direct-call" : "G3/no-backend-leak", sf.fileName, S.lineOf(sf, n.getStart(sf)), n.text);
}
function checkBeCall(n: ts.Node, tg: Tg, bind: BMap, sf: ts.SourceFile, out: Violation[]): void {
  if (tg.beFn && isCallOf(n, tg.beFn) && !isGuardedCall(n, tg, bind))
    S.add(out, "G3/tx-guard-required", sf.fileName, S.lineOf(sf, n.getStart(sf)), tg.beFn);
}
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
    checkBeCall(n, tg, bind, sf, out);
    ts.forEachChild(n, collect);
  };
  collect(sf);
  if (beCtx) checkBackendExports(beCtx);
  const walk = (n: ts.Node): void => {
    if (ts.isIdentifier(n) && !isAllowedTx(n, tg) && txDecls.has(bind.get(n) ?? n)) reportTxUse(n, sf, out);
    ts.forEachChild(n, walk);
  };
  if (txDecls.size > 0) walk(sf);
}
