import ts from "typescript";
import { type BeCtx, checkBackendExports, isCallOf, isSym, symOf, trackBeVar, unwrap } from "./g3-be.ts";
import * as P from "./policy.ts";
import * as S from "./scan.ts";
import type { Violation } from "./scan.ts";

type Tg = {
  ch: ts.TypeChecker;
  isS: ts.Symbol | undefined;
  txS: ts.Symbol | undefined;
  txValS: ts.Symbol | undefined;
  beS: ts.Symbol | undefined;
};

function makeChecker(sf: ts.SourceFile): ts.TypeChecker {
  const host: ts.CompilerHost = {
    getSourceFile: (f) => (f === sf.fileName ? sf : undefined),
    writeFile: () => undefined,
    getCurrentDirectory: () => "",
    getDirectories: () => [],
    fileExists: (f) => f === sf.fileName,
    readFile: () => undefined,
    getCanonicalFileName: (f) => f,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
    getDefaultLibFileName: () => "lib.d.ts",
  };
  const opts: ts.CompilerOptions = { noLib: true, noResolve: true, allowJs: true, jsx: ts.JsxEmit.Preserve };
  return ts.createProgram([sf.fileName], opts, host).getTypeChecker();
}
const isTypeOnlyClause = (cl: ts.ImportClause | undefined): boolean => cl?.phaseModifier === ts.SyntaxKind.TypeKeyword;
function findImpEl(st: ts.ImportDeclaration, exp: string, valOnly: boolean): ts.ImportSpecifier | undefined {
  if (valOnly && isTypeOnlyClause(st.importClause)) return undefined;
  const nb = st.importClause?.namedBindings;
  if (!nb || !ts.isNamedImports(nb)) return undefined;
  return nb.elements.find((e) => (e.propertyName ?? e.name).text === exp && (!valOnly || !e.isTypeOnly));
}
function findImp(sf: ts.SourceFile, mod: string, exp: string, valOnly = false): ts.ImportSpecifier | null {
  for (const st of sf.statements.filter(ts.isImportDeclaration)) {
    if (!ts.isStringLiteral(st.moduleSpecifier) || st.moduleSpecifier.text !== mod) continue;
    const el = findImpEl(st, exp, valOnly);
    if (el) return el;
  }
  return null;
}
function buildTg(sf: ts.SourceFile): Tg | null {
  const [isImp, txImp, txValImp, beImp] = [
    findImp(sf, "drizzle-orm", "is", true),
    findImp(sf, "drizzle-orm/pg-core", "PgTransaction"),
    findImp(sf, "drizzle-orm/pg-core", "PgTransaction", true),
    findImp(sf, P.TG_BACKEND_SPEC, "createPostgresTransactionBackend", true),
  ];
  if (!txImp && !beImp) return null;
  const ch = makeChecker(sf);
  const sym = (i: ts.ImportSpecifier | null): ts.Symbol | undefined => (i ? ch.getSymbolAtLocation(i.name) : undefined);
  return { ch, isS: sym(isImp), txS: sym(txImp), txValS: sym(txValImp), beS: sym(beImp) };
}
const guardTx = (n: ts.Node, tg: Tg): ts.Identifier | null => {
  if (!isCallOf(n, tg.ch, tg.isS) || !n.arguments[0] || !isSym(tg.ch, n.arguments[1], tg.txValS)) return null;
  const a0 = unwrap(n.arguments[0]);
  return ts.isIdentifier(a0) ? a0 : null;
};
const typedTx = (n: ts.Node, tg: Tg): ts.Identifier | null => {
  if (!tg.txS || !(ts.isParameter(n) || ts.isVariableDeclaration(n)) || !ts.isIdentifier(n.name)) return null;
  return n.type && ts.isTypeReferenceNode(n.type) && isSym(tg.ch, n.type.typeName, tg.txS) ? n.name : null;
};
const isPosGuard = (p: ts.Node, cur: ts.Node, tg: Tg, decl: ts.Symbol): boolean => {
  if (!ts.isIfStatement(p) || p.thenStatement !== cur) return false;
  const g = guardTx(unwrap(p.expression), tg);
  return Boolean(g && symOf(tg.ch, g) === decl);
};
const isNegGuard = (e: ts.Expression, tg: Tg, decl: ts.Symbol): boolean => {
  const u = unwrap(e);
  if (!ts.isPrefixUnaryExpression(u) || u.operator !== ts.SyntaxKind.ExclamationToken) return false;
  const g = guardTx(unwrap(u.operand), tg);
  return Boolean(g && symOf(tg.ch, g) === decl);
};
const exits = (s: ts.Statement): boolean => {
  const last = ts.isBlock(s) ? s.statements.at(-1) : undefined;
  return ts.isReturnStatement(s) || ts.isThrowStatement(s) || Boolean(last && exits(last));
};
const hasPriorExitGuard = (blk: ts.Block, cur: ts.Node, tg: Tg, decl: ts.Symbol): boolean => {
  const idx = blk.statements.indexOf(cur as ts.Statement);
  return (
    idx > 0 &&
    blk.statements
      .slice(0, idx)
      .some((st) => ts.isIfStatement(st) && isNegGuard(st.expression, tg, decl) && exits(st.thenStatement))
  );
};
const isGuardNode = (p: ts.Node, cur: ts.Node, tg: Tg, decl: ts.Symbol): boolean =>
  isPosGuard(p, cur, tg, decl) || (ts.isBlock(p) && hasPriorExitGuard(p, cur, tg, decl));
const stopsWalk = (n: ts.Node | undefined): boolean => !n || ts.isFunctionLike(n) || ts.isSourceFile(n);
function isGuardedCall(call: ts.CallExpression, tg: Tg): boolean {
  const a0 = call.arguments[0] ? unwrap(call.arguments[0]) : undefined;
  const decl = a0 && ts.isIdentifier(a0) ? symOf(tg.ch, a0) : undefined;
  if (!decl) return false;
  for (let cur: ts.Node = call; !stopsWalk(cur.parent); cur = cur.parent) {
    if (isGuardNode(cur.parent, cur, tg, decl)) return true;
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
  return skip || guardTx(p, tg) === n || (isCallOf(p, tg.ch, tg.beS) && p.arguments[0] === n);
};
function reportTxUse(n: ts.Identifier, sf: ts.SourceFile, out: Violation[]): void {
  const p = n.parent;
  const dir = (ts.isPropertyAccessExpression(p) || ts.isElementAccessExpression(p)) && p.expression === n;
  S.add(out, dir ? "G3/no-tx-direct-call" : "G3/no-backend-leak", sf.fileName, S.lineOf(sf, n.getStart(sf)), n.text);
}
function checkBeCall(n: ts.Node, tg: Tg, sf: ts.SourceFile, out: Violation[]): void {
  if (tg.beS && isCallOf(n, tg.ch, tg.beS) && !isGuardedCall(n, tg))
    S.add(out, "G3/tx-guard-required", sf.fileName, S.lineOf(sf, n.getStart(sf)), tg.beS.name);
}
export function checkTxBoundary(sf: ts.SourceFile, out: Violation[]): void {
  const tg = buildTg(sf);
  if (!tg) return;
  const [txDecls, be] = [new Set<ts.Symbol>(), new Set<ts.Symbol>()];
  const beCtx: BeCtx | null = tg.beS ? { sf, ch: tg.ch, be, beSym: tg.beS, out } : null;
  const collect = (n: ts.Node): void => {
    const id = guardTx(n, tg) ?? typedTx(n, tg);
    const s = id ? symOf(tg.ch, id) : undefined;
    if (s) txDecls.add(s);
    if (beCtx) trackBeVar(n, beCtx);
    checkBeCall(n, tg, sf, out);
    ts.forEachChild(n, collect);
  };
  collect(sf);
  if (beCtx) checkBackendExports(beCtx);
  const walk = (n: ts.Node): void => {
    if (ts.isIdentifier(n) && !isAllowedTx(n, tg)) {
      const s = symOf(tg.ch, n);
      if (s && txDecls.has(s)) reportTxUse(n, sf, out);
    }
    ts.forEachChild(n, walk);
  };
  if (txDecls.size > 0) walk(sf);
}
