import ts from "typescript";
import { unwrapValueExpr } from "./ui-slot-eval.ts";

export type NamesOf = (expr: ts.Expression) => { receiver: ts.Expression; names: readonly string[] } | undefined;
type IsOwnRoot = (expr: ts.Expression) => boolean;
type GuardCtx = {
  readonly hitSym: ts.Symbol;
  readonly checker: ts.TypeChecker;
  readonly namesOf: NamesOf;
  readonly isOwnRoot: IsOwnRoot;
};
type GuardState = { sawGuard: boolean };
type Proof = "unguarded" | "guarded";
type CheckRes = "bad" | "exit" | Proof;

const NULL_OPS = new Set([
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
]);

const unwrapExpr = unwrapValueExpr;

const isHitId = (n: ts.Node, g: GuardCtx): boolean =>
  ts.isIdentifier(n) &&
  !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n) &&
  g.checker.getSymbolAtLocation(n) === g.hitSym;

const isNullish = (e: ts.Expression): boolean =>
  e.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(e) && e.text === "undefined");

function hasHitRef(node: ts.Node | undefined, g: GuardCtx): boolean {
  if (!node) return false;
  if (isHitId(node, g)) return true;
  return Boolean(ts.forEachChild(node, (c) => hasHitRef(c, g) || undefined));
}

function isContainsCall(raw: ts.Expression, g: GuardCtx): boolean {
  const e = unwrapExpr(raw);
  if (!ts.isCallExpression(e)) return false;
  const info = g.namesOf(e.expression);
  const arg = e.arguments[0];
  return Boolean(info?.names.includes("contains") && arg && isHitId(unwrapExpr(arg), g) && g.isOwnRoot(info.receiver));
}

function isNullComparison(e: ts.BinaryExpression, g: GuardCtx): boolean {
  if (!NULL_OPS.has(e.operatorToken.kind)) return false;
  const [left, right] = [unwrapExpr(e.left), unwrapExpr(e.right)];
  return (isHitId(left, g) && isNullish(right)) || (isNullish(left) && isHitId(right, g));
}

function isBoolWrap(e: ts.Expression, g: GuardCtx): boolean {
  const ok = ts.isCallExpression(e) && ts.isIdentifier(e.expression) && e.expression.text === "Boolean";
  return Boolean(ok && e.arguments[0] && isHitId(unwrapExpr(e.arguments[0]), g));
}

function isSafeBinary(e: ts.BinaryExpression, g: GuardCtx): boolean {
  const op = e.operatorToken.kind;
  if (op === ts.SyntaxKind.AmpersandAmpersandToken || op === ts.SyntaxKind.BarBarToken) {
    return isSafeTest(e.left, g) && isSafeTest(e.right, g);
  }
  return isNullComparison(e, g);
}

function isSafeTest(raw: ts.Expression, g: GuardCtx): boolean {
  const e = unwrapExpr(raw);
  if (isHitId(e, g) || isContainsCall(e, g) || isBoolWrap(e, g)) return true;
  if (ts.isPrefixUnaryExpression(e) && e.operator === ts.SyntaxKind.ExclamationToken) return isSafeTest(e.operand, g);
  return ts.isBinaryExpression(e) && isSafeBinary(e, g);
}

function posContains(raw: ts.Expression, g: GuardCtx): boolean {
  const e = unwrapExpr(raw);
  if (isContainsCall(e, g)) return true;
  if (!ts.isBinaryExpression(e) || e.operatorToken.kind !== ts.SyntaxKind.AmpersandAmpersandToken) return false;
  return posContains(e.left, g) || (isSafeTest(e.left, g) && posContains(e.right, g));
}

function negContains(raw: ts.Expression, g: GuardCtx): boolean {
  const e = unwrapExpr(raw);
  if (ts.isPrefixUnaryExpression(e) && e.operator === ts.SyntaxKind.ExclamationToken) return posContains(e.operand, g);
  if (!ts.isBinaryExpression(e) || e.operatorToken.kind !== ts.SyntaxKind.BarBarToken) return false;
  return negContains(e.left, g) || (isSafeTest(e.left, g) && negContains(e.right, g));
}

const isJump = (s: ts.Statement): boolean =>
  ts.isReturnStatement(s) || ts.isThrowStatement(s) || ts.isBreakStatement(s) || ts.isContinueStatement(s);
function mergeBranches(a: CheckRes, b: CheckRes): CheckRes {
  if (a === "bad" || b === "bad") return "bad";
  if (a === "exit") return b;
  if (b === "exit") return a;
  return a === b ? a : "unguarded";
}

function checkGuardedExpr(raw: ts.Expression, g: GuardCtx, st: GuardState): boolean {
  const e = unwrapExpr(raw);
  if (ts.isConditionalExpression(e) && posContains(e.condition, g)) {
    st.sawGuard = true;
    return !hasHitRef(e.whenFalse, g) || checkGuardedExpr(e.whenFalse, g, st);
  }
  const isAnd = ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken;
  if (isAnd && posContains(e.left, g)) {
    st.sawGuard = true;
    return true;
  }
  return !hasHitRef(e, g);
}

function ifBranchProofs(e: ts.Expression, g: GuardCtx, p: Proof): readonly [Proof, Proof] | null {
  if (p === "guarded") return ["guarded", "guarded"];
  if (posContains(e, g)) return ["guarded", "unguarded"];
  if (negContains(e, g)) return ["unguarded", "guarded"];
  return hasHitRef(e, g) && !isSafeTest(e, g) ? null : ["unguarded", "unguarded"];
}
function checkIfStmt(stmt: ts.IfStatement, g: GuardCtx, st: GuardState, proof: Proof): CheckRes {
  const proofs = ifBranchProofs(stmt.expression, g, proof);
  if (!proofs) return "bad";
  if (proofs[0] !== proofs[1]) st.sawGuard = true;
  const thenRes = checkStmt(stmt.thenStatement, g, st, proofs[0]);
  if (thenRes === "bad") return "bad";
  const elseRes = stmt.elseStatement ? checkStmt(stmt.elseStatement, g, st, proofs[1]) : proofs[1];
  return mergeBranches(thenRes, elseRes);
}

function isGuardedValueStmt(stmt: ts.Statement, g: GuardCtx, st: GuardState): boolean {
  if (ts.isExpressionStatement(stmt)) return checkGuardedExpr(stmt.expression, g, st);
  if (ts.isReturnStatement(stmt)) return !stmt.expression || checkGuardedExpr(stmt.expression, g, st);
  return !hasHitRef(stmt, g);
}

function checkStmt(stmt: ts.Statement, g: GuardCtx, st: GuardState, proof: Proof): CheckRes {
  if (ts.isIfStatement(stmt)) return checkIfStmt(stmt, g, st, proof);
  if (ts.isBlock(stmt)) return checkStmts(stmt.statements, g, st, proof);
  if (proof === "unguarded" && !isGuardedValueStmt(stmt, g, st)) return "bad";
  return isJump(stmt) ? "exit" : proof;
}

function checkStmts(stmts: readonly ts.Statement[], g: GuardCtx, st: GuardState, proof: Proof): CheckRes {
  let cur: Proof = proof;
  for (const stmt of stmts) {
    const res = checkStmt(stmt, g, st, cur);
    if (res === "bad" || res === "exit") return res;
    cur = res;
  }
  return cur;
}

function isDirectContainsArg(node: ts.CallExpression, namesOf: NamesOf, isOwnRoot: IsOwnRoot): boolean {
  if (!ts.isCallExpression(node.parent) || node.parent.arguments[0] !== node) return false;
  const info = namesOf(node.parent.expression);
  return Boolean(info?.names.includes("contains") && isOwnRoot(info.receiver));
}

const laterOk = (decls: readonly ts.VariableDeclaration[], g: GuardCtx, st: GuardState): boolean =>
  decls.every((d) => !hasHitRef(d.name, g) && (!d.initializer || checkGuardedExpr(d.initializer, g, st)));

function constBlockDecl(node: ts.CallExpression, checker: ts.TypeChecker) {
  const decl = node.parent;
  if (!ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name)) return undefined;
  const list = decl.parent;
  if (!ts.isVariableDeclarationList(list) || !(list.flags & ts.NodeFlags.Const)) return undefined;
  const [stmt, hitSym] = [list.parent, checker.getSymbolAtLocation(decl.name)];
  if (!hitSym || !ts.isVariableStatement(stmt) || !ts.isBlock(stmt.parent)) return undefined;
  const later = list.declarations.slice(list.declarations.indexOf(decl) + 1);
  return { later, rest: stmt.parent.statements.slice(stmt.parent.statements.indexOf(stmt) + 1), hitSym };
}

export function isClosestResultBounded(
  node: ts.CallExpression,
  checker: ts.TypeChecker,
  namesOf: NamesOf,
  isOwnRoot: IsOwnRoot,
): boolean {
  if (isDirectContainsArg(node, namesOf, isOwnRoot)) return true;
  const info = constBlockDecl(node, checker);
  if (!info) return false;
  const [ctx, st] = [{ hitSym: info.hitSym, checker, namesOf, isOwnRoot }, { sawGuard: false }];
  return laterOk(info.later, ctx, st) && checkStmts(info.rest, ctx, st, "unguarded") !== "bad" && st.sawGuard;
}
