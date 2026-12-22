import ts from "typescript";
import { resolveComponentIds, resolveConstDecl, unwrapExpr } from "./ui-component-ids.ts";
import { isSameSymbol, matchesExprType, resolveSymbol, type UiContractSymbols } from "./ui-contract-symbols.ts";
import { isImmutableConst, type BranchPath, type ForkAlloc, type SafeArgCheck } from "./ui-immutability.ts";
import { resolveObjectsWith, type PropValue, type ResolveCtx, type ResolvedObject } from "./ui-object-props.ts";

export { loadUiContractSymbols, type UiContractSymbols } from "./ui-contract-symbols.ts";

const isProvideCallee = (e: ts.Expression): boolean =>
  (ts.isPropertyAccessExpression(e) && e.name.text === "provide") || (ts.isIdentifier(e) && e.text === "provide");

function matchesUiPluginNode(
  expr: ts.Expression,
  syms: UiContractSymbols,
  checker: ts.TypeChecker,
  active: Set<ts.Node>,
): boolean {
  if (ts.isIdentifier(expr) || ts.isPropertyAccessExpression(expr)) {
    if (isSameSymbol(resolveSymbol(checker, checker.getSymbolAtLocation(expr)), syms.uiPlugin)) return true;
  }
  const init = ts.isIdentifier(expr) ? resolveConstDecl(expr, checker)?.initializer : undefined;
  return !!init && isUiPluginExpr(init, syms, checker, active);
}

function isUiPluginExpr(
  raw: ts.Expression,
  syms: UiContractSymbols,
  checker: ts.TypeChecker,
  active = new Set<ts.Node>(),
): boolean {
  const expr = unwrapExpr(raw);
  if (!syms.uiPlugin || active.has(expr)) return false;
  active.add(expr);
  try {
    return matchesUiPluginNode(expr, syms, checker, active);
  } finally {
    active.delete(expr);
  }
}

export function resolvePropStrings(prop: PropValue, checker: ts.TypeChecker): string[] | null {
  if (prop.kind === "absent") return [];
  if (prop.kind === "unresolved") return null;
  const out: string[] = [];
  for (const expr of prop.exprs) {
    const resolved = resolveComponentIds(expr, checker);
    if (!resolved?.length) return null;
    out.push(...resolved);
  }
  return out;
}

export function isRegistrationCall(
  call: ts.CallExpression,
  file: string,
  syms: UiContractSymbols,
  checker: ts.TypeChecker,
): boolean {
  const [tok, mod] = call.arguments;
  if (!tok || !mod) return false;
  if (isUiPluginExpr(call.expression, syms, checker)) return true;
  if (file === syms.contractIndex || !isProvideCallee(call.expression)) return false;
  return (
    matchesExprType(tok, syms.uiToken, checker, new Set()) || matchesExprType(mod, syms.uiModule, checker, new Set())
  );
}

interface ModuleResolution {
  readonly objects: readonly ResolvedObject[];
  readonly unresolved: boolean;
}

function resolveArray(arr: ts.ArrayLiteralExpression, checker: ts.TypeChecker, ctx: ResolveCtx): ModuleResolution {
  const parts = arr.elements.map((el) => resolveModulesWith(ts.isSpreadElement(el) ? el.expression : el, checker, ctx));
  return { objects: parts.flatMap((p) => p.objects), unresolved: parts.some((p) => p.unresolved) };
}

function resolveCondModule(node: ts.ConditionalExpression, checker: ts.TypeChecker, ctx: ResolveCtx): ModuleResolution {
  const fork = ctx.nextFork();
  const a = resolveModulesWith(node.whenTrue, checker, { ...ctx, path: [...ctx.path, { fork, arm: 0 }] });
  const b = resolveModulesWith(node.whenFalse, checker, { ...ctx, path: [...ctx.path, { fork, arm: 1 }] });
  return { objects: [...a.objects, ...b.objects], unresolved: a.unresolved || b.unresolved };
}

function resolveIdentModule(node: ts.Identifier, checker: ts.TypeChecker, ctx: ResolveCtx): ModuleResolution {
  const decl = resolveConstDecl(node, checker);
  return decl?.initializer && isImmutableConst(decl, checker, ctx.isSafeArg)
    ? resolveModulesWith(decl.initializer, checker, ctx)
    : { objects: [], unresolved: true };
}

function resolveModuleNode(node: ts.Expression, checker: ts.TypeChecker, ctx: ResolveCtx): ModuleResolution {
  if (ts.isArrayLiteralExpression(node)) return resolveArray(node, checker, ctx);
  if (ts.isIdentifier(node)) return resolveIdentModule(node, checker, ctx);
  if (ts.isConditionalExpression(node)) return resolveCondModule(node, checker, ctx);
  ctx.active.delete(node);
  const objs = resolveObjectsWith(node, checker, ctx);
  return { objects: objs ?? [], unresolved: !objs };
}

function resolveModulesWith(raw: ts.Expression, checker: ts.TypeChecker, ctx: ResolveCtx): ModuleResolution {
  const node = unwrapExpr(raw);
  if (ctx.active.has(node)) return { objects: [], unresolved: true };
  ctx.active.add(node);
  try {
    return resolveModuleNode(node, checker, ctx);
  } finally {
    ctx.active.delete(node);
  }
}

export function resolveModules(
  raw: ts.Expression,
  checker: ts.TypeChecker,
  nextFork: ForkAlloc,
  isSafeArg?: SafeArgCheck,
): ModuleResolution {
  const path: BranchPath = [];
  return resolveModulesWith(raw, checker, { active: new Set<ts.Node>(), path, nextFork, isSafeArg });
}
