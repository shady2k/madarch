import path from "node:path";
import ts from "typescript";
import {
  defaultExportProps,
  type ComponentContract,
  type ContractSymbol,
  type TypeInfo,
} from "./sdk-component-props.ts";
import { collectUiPluginModules, type ExprEnv, type SlotDeclaration } from "./ui-contributions.ts";
export type { ComponentContract, ContractSymbol, TypeInfo };

interface PluginIndexCtx {
  readonly program: ts.Program;
  readonly checker: ts.TypeChecker;
  readonly root: string;
  readonly resolve: (sym: ts.Symbol | undefined) => ContractSymbol | undefined;
  readonly typeInfo: (type: ts.Type) => TypeInfo;
  readonly components: Map<string, ComponentContract>;
  readonly isUiPluginCall: (call: ts.CallExpression) => boolean;
}

const joinRelative = (indexFile: string, rel: string): string =>
  path.posix.normalize(path.posix.join(path.posix.dirname(indexFile), rel));

function unwrapExpr(expr: ts.Expression): ts.Expression {
  if (
    ts.isParenthesizedExpression(expr) ||
    ts.isAsExpression(expr) ||
    ts.isSatisfiesExpression(expr) ||
    ts.isNonNullExpression(expr)
  ) {
    return unwrapExpr(expr.expression);
  }
  return expr;
}

function varBoundOrInit(expr: ts.Identifier, checker: ts.TypeChecker, env: ExprEnv) {
  const sym = ts.isShorthandPropertyAssignment(expr.parent)
    ? checker.getShorthandAssignmentValueSymbol(expr.parent)
    : checker.getSymbolAtLocation(expr);
  const bound = sym ? env.get(sym) : undefined;
  if (bound) return bound;
  const decl = sym?.valueDeclaration;
  return decl && ts.isVariableDeclaration(decl) && decl.initializer ? { expr: decl.initializer, env } : undefined;
}
function unwrapUrlExpr(raw: ts.Expression, checker: ts.TypeChecker, env: ExprEnv) {
  const expr = unwrapExpr(raw);
  if (ts.isPropertyAccessExpression(expr) && expr.name.text === "pathname") return { expr: expr.expression, env };
  return ts.isIdentifier(expr) ? varBoundOrInit(expr, checker, env) : undefined;
}
function urlArgEntry(indexFile: string, unwrapped: ts.Expression): string | null {
  const arg = ts.isNewExpression(unwrapped) ? unwrapped.arguments?.[0] : undefined;
  return arg && ts.isStringLiteralLike(arg) ? joinRelative(indexFile, arg.text) : null;
}
function resolveUrlEntry(
  indexFile: string,
  expr: ts.Expression | undefined,
  checker: ts.TypeChecker,
  env: ExprEnv,
  seen = new Set<ts.Expression>(),
): string | null {
  if (!expr || seen.has(expr)) return null;
  seen.add(expr);
  const unwrapped = unwrapExpr(expr);
  if (ts.isStringLiteralLike(unwrapped)) return joinRelative(indexFile, unwrapped.text);
  const inner = unwrapUrlExpr(unwrapped, checker, env);
  return inner ? resolveUrlEntry(indexFile, inner.expr, checker, inner.env, seen) : urlArgEntry(indexFile, unwrapped);
}

function unwrapAlias(sym: ts.Symbol, checker: ts.TypeChecker): ts.Symbol {
  return sym.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(sym) : sym;
}

function hasDecl(sym: ts.Symbol | undefined, decls: ReadonlySet<ts.Declaration>, checker: ts.TypeChecker): boolean {
  if (!sym) return false;
  const target = unwrapAlias(sym, checker);
  return Boolean(target.declarations?.some((d) => decls.has(d)) || sym.declarations?.some((d) => decls.has(d)));
}

function bindingKey(decl: ts.BindingElement, fallback: string): string {
  const name = decl.propertyName;
  if (!name) return fallback;
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) return name.text;
  return fallback;
}

function staticKey(node: ts.Expression): string | undefined {
  const expr = unwrapExpr(node);
  return ts.isStringLiteralLike(expr) ? expr.text : undefined;
}

function isDestructuredMember(
  id: ts.Identifier,
  member: string,
  checker: ts.TypeChecker,
  decls: ReadonlySet<ts.Declaration>,
): boolean {
  const decl = checker.getSymbolAtLocation(id)?.valueDeclaration;
  if (!decl || !ts.isBindingElement(decl) || !ts.isObjectBindingPattern(decl.parent)) return false;
  if (bindingKey(decl, id.text) !== member) return false;
  const owner = decl.parent.parent;
  const init = ts.isVariableDeclaration(owner) ? owner.initializer : undefined;
  if (!init) return false;
  return hasDecl(checker.getPropertyOfType(checker.getTypeAtLocation(init), member), decls, checker);
}

function isIdentifierFromDecls(
  expr: ts.Identifier,
  member: string,
  checker: ts.TypeChecker,
  decls: ReadonlySet<ts.Declaration>,
  seen: Set<ts.Symbol>,
): boolean {
  const sym = checker.getSymbolAtLocation(expr);
  if (!sym || seen.has(sym)) return false;
  seen.add(sym);
  if (hasDecl(sym, decls, checker) || isDestructuredMember(expr, member, checker, decls)) return true;
  const decl = sym.valueDeclaration;
  const init = decl && ts.isVariableDeclaration(decl) ? decl.initializer : undefined;
  return init ? isExprFromDecls(init, member, checker, decls, seen) : false;
}

function isExprFromDecls(
  raw: ts.Expression,
  member: string,
  checker: ts.TypeChecker,
  decls: ReadonlySet<ts.Declaration>,
  seen = new Set<ts.Symbol>(),
): boolean {
  const expr = unwrapExpr(raw);
  if (ts.isPropertyAccessExpression(expr) && expr.name.text === member) {
    return hasDecl(checker.getSymbolAtLocation(expr), decls, checker);
  }
  if (ts.isElementAccessExpression(expr) && staticKey(expr.argumentExpression) === member) {
    return hasDecl(checker.getPropertyOfType(checker.getTypeAtLocation(expr.expression), member), decls, checker);
  }
  return ts.isIdentifier(expr) && isIdentifierFromDecls(expr, member, checker, decls, seen);
}

export function isSdkCall(
  node: ts.CallExpression,
  checker: ts.TypeChecker,
  decls: ReadonlySet<ts.Declaration>,
): boolean {
  return decls.size > 0 && isExprFromDecls(node.expression, "component", checker, decls);
}

export function isUiPluginCall(
  node: ts.CallExpression,
  checker: ts.TypeChecker,
  decls: ReadonlySet<ts.Declaration>,
): boolean {
  return decls.size > 0 && isExprFromDecls(node.expression, "uiPlugin", checker, decls);
}

function recordComponent(mod: SlotDeclaration, rel: string, ctx: PluginIndexCtx): void {
  const entry = resolveUrlEntry(rel, mod.entry, ctx.checker, mod.bindings);
  const contract: ComponentContract = entry ? defaultExportProps(entry, ctx) : { contracts: [], unresolved: true };
  for (const id of mod.componentIds) ctx.components.set(id, contract);
}

export function scanPluginIndex(
  sf: ts.SourceFile,
  rel: string,
  ctx: PluginIndexCtx,
): { hasTheme: boolean; hasOther: boolean } {
  let hasTheme = false;
  let hasOther = false;
  for (const mod of collectUiPluginModules(sf, ctx.checker, ctx.isUiPluginCall)) {
    if (mod.slots.includes("theme")) hasTheme = true;
    if (mod.slots.some((s) => s !== "theme")) hasOther = true;
    if (mod.slots.includes("component")) recordComponent(mod, rel, ctx);
  }
  return { hasTheme, hasOther };
}
