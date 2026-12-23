import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

import { unwrapExpr } from "./ui-component-ids.ts";

const CONTRACT_INDEX = "packages/contracts/ui/src/index.ts";
const CONTRACT_CONTRIB = "packages/contracts/ui/src/contribution.ts";
const WRAPPER_TYPES = /^(?:Extract|Readonly|Array|ReadonlyArray)$/;

export interface UiContractSymbols {
  readonly uiPlugin: ts.Symbol | undefined;
  readonly uiToken: ts.Symbol | undefined;
  readonly uiModule: ts.Symbol | undefined;
  readonly uiContribution: ts.Symbol | undefined;
  readonly contractIndex: string;
}

export function resolveSymbol(checker: ts.TypeChecker, raw: ts.Symbol | undefined): ts.Symbol | undefined {
  let sym = raw;
  const seen = new Set<ts.Symbol>();
  while (sym && sym.flags & ts.SymbolFlags.Alias && !seen.has(sym)) {
    seen.add(sym);
    const next = checker.getAliasedSymbol(sym);
    if (next === sym || next.name === "unknown") return undefined;
    sym = next;
  }
  return sym;
}

function declKey(decl: ts.Declaration): string {
  const file = decl.getSourceFile().fileName;
  const real = fs.existsSync(file) ? fs.realpathSync(file) : file;
  return `${real}:${String(decl.pos)}:${String(decl.end)}`;
}

export function isSameSymbol(a: ts.Symbol | undefined, b: ts.Symbol | undefined): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  const keysB = new Set((b.declarations ?? []).map(declKey));
  return (a.declarations ?? []).some((d) => keysB.has(declKey(d)));
}

function moduleExport(program: ts.Program, root: string, rel: string, name: string): ts.Symbol | undefined {
  const sf = program.getSourceFile(path.resolve(root, rel));
  const checker = program.getTypeChecker();
  const modSym = sf ? checker.getSymbolAtLocation(sf) : undefined;
  return modSym
    ? resolveSymbol(
        checker,
        checker.getExportsOfModule(modSym).find((s) => s.name === name),
      )
    : undefined;
}

export function loadUiContractSymbols(program: ts.Program, root: string): UiContractSymbols {
  const idx = (name: string) =>
    moduleExport(program, root, CONTRACT_INDEX, name) ?? moduleExport(program, root, CONTRACT_CONTRIB, name);
  return {
    uiPlugin: moduleExport(program, root, CONTRACT_INDEX, "uiPlugin"),
    uiToken: idx("UiToken"),
    uiModule: idx("UiModule"),
    uiContribution: idx("UiContribution"),
    contractIndex: CONTRACT_INDEX,
  };
}

function matchesAliasDecl(
  sym: ts.Symbol | undefined,
  target: ts.Symbol,
  checker: ts.TypeChecker,
  active: Set<ts.Node>,
): boolean {
  const aliasDecl = sym?.declarations?.find(ts.isTypeAliasDeclaration);
  if (!aliasDecl || active.has(aliasDecl)) return false;
  active.add(aliasDecl);
  try {
    return matchesTypeSymbol(aliasDecl.type, target, checker, active);
  } finally {
    active.delete(aliasDecl);
  }
}

function matchesWrapperArg(
  t: ts.TypeReferenceNode,
  target: ts.Symbol,
  checker: ts.TypeChecker,
  active: Set<ts.Node>,
): boolean {
  if (!ts.isIdentifier(t.typeName) || !WRAPPER_TYPES.test(t.typeName.text)) return false;
  return !!t.typeArguments?.some((a) => matchesTypeSymbol(a, target, checker, active));
}

function matchesTypeName(
  t: ts.TypeReferenceNode,
  target: ts.Symbol,
  checker: ts.TypeChecker,
  active: Set<ts.Node>,
): boolean {
  const sym = resolveSymbol(checker, checker.getSymbolAtLocation(t.typeName));
  return (
    isSameSymbol(sym, target) ||
    matchesAliasDecl(sym, target, checker, active) ||
    matchesWrapperArg(t, target, checker, active)
  );
}

const unwrapTypeNode = (t: ts.TypeNode): ts.TypeNode =>
  ts.isParenthesizedTypeNode(t) || ts.isTypeOperatorNode(t) ? unwrapTypeNode(t.type) : t;

export function matchesTypeSymbol(
  raw: ts.TypeNode | undefined,
  target: ts.Symbol | undefined,
  checker: ts.TypeChecker,
  active = new Set<ts.Node>(),
): boolean {
  if (!raw || !target) return false;
  const t = unwrapTypeNode(raw);
  if (ts.isArrayTypeNode(t)) return matchesTypeSymbol(t.elementType, target, checker, active);
  if (ts.isUnionTypeNode(t)) return t.types.some((item) => matchesTypeSymbol(item, target, checker, active));
  return ts.isTypeReferenceNode(t) && matchesTypeName(t, target, checker, active);
}

const isTypedCast = (raw: ts.Expression, target: ts.Symbol, checker: ts.TypeChecker): boolean =>
  (ts.isAsExpression(raw) || ts.isSatisfiesExpression(raw)) && matchesTypeSymbol(raw.type, target, checker);

function declMatchesType(
  expr: ts.Identifier,
  target: ts.Symbol,
  checker: ts.TypeChecker,
  active: Set<ts.Node>,
): boolean {
  const decl = resolveSymbol(checker, checker.getSymbolAtLocation(expr))?.valueDeclaration;
  if (!decl || !(ts.isVariableDeclaration(decl) || ts.isParameter(decl))) return false;
  if (matchesTypeSymbol(decl.type, target, checker)) return true;
  return (
    ts.isVariableDeclaration(decl) && !!decl.initializer && matchesExprType(decl.initializer, target, checker, active)
  );
}

export function matchesExprType(
  raw: ts.Expression,
  target: ts.Symbol | undefined,
  checker: ts.TypeChecker,
  active: Set<ts.Node>,
): boolean {
  if (!target) return false;
  if (isTypedCast(raw, target, checker)) return true;
  const expr = unwrapExpr(raw);
  if (!ts.isIdentifier(expr) || active.has(expr)) return false;
  active.add(expr);
  try {
    return declMatchesType(expr, target, checker, active);
  } finally {
    active.delete(expr);
  }
}
