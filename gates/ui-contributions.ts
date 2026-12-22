import ts from "typescript";
import {
  constInit,
  EMPTY_ENV,
  resolveIds,
  unwrapValueExpr,
  valueSymbol,
  type ExprBinding,
  type ExprEnv,
} from "./ui-slot-eval.ts";
import { objectProperty } from "./ui-static-values.ts";

export { resolveIds, type ExprEnv };

export interface SlotDeclaration {
  readonly node: ts.ObjectLiteralExpression;
  readonly slots: readonly string[];
  readonly componentIds: readonly string[];
  readonly rootComponentIds: readonly string[];
  readonly entry: ts.Expression | undefined;
  readonly bindings: ExprEnv;
}

type EntryObj = { obj: ts.ObjectLiteralExpression; env: ExprEnv };

function slotProperty(node: ts.ObjectLiteralExpression, name: string): ts.Expression | undefined {
  const direct = objectProperty(node, name);
  if (direct) return direct;
  const shorthand = node.properties.find(
    (item): item is ts.ShorthandPropertyAssignment => ts.isShorthandPropertyAssignment(item) && item.name.text === name,
  );
  return shorthand?.name;
}

export function extractSlotDeclaration(
  node: ts.ObjectLiteralExpression,
  checker: ts.TypeChecker,
  bindings: ExprEnv = EMPTY_ENV,
): SlotDeclaration {
  return {
    node,
    slots: resolveIds(slotProperty(node, "slot"), checker, bindings),
    componentIds: resolveIds(slotProperty(node, "componentId"), checker, bindings),
    rootComponentIds: resolveIds(slotProperty(node, "rootComponentId"), checker, bindings),
    entry: slotProperty(node, "entry"),
    bindings,
  };
}

const isFnNode = (n: ts.Node): n is ts.FunctionLikeDeclaration =>
  ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isArrowFunction(n);

function declToFn(decl: ts.Declaration | undefined): ts.FunctionLikeDeclaration | undefined {
  if (!decl) return undefined;
  if (isFnNode(decl)) return decl;
  if (!ts.isVariableDeclaration(decl) || !decl.initializer) return undefined;
  const init = unwrapValueExpr(decl.initializer);
  return isFnNode(init) ? init : undefined;
}

function resolveCalleeFn(expr: ts.Expression, checker: ts.TypeChecker): ts.FunctionLikeDeclaration | undefined {
  const sym = checker.getSymbolAtLocation(unwrapValueExpr(expr));
  const target = sym && sym.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(sym) : sym;
  return declToFn(target?.valueDeclaration);
}

function bindCallParams(
  fn: ts.FunctionLikeDeclaration,
  call: ts.CallExpression,
  checker: ts.TypeChecker,
  callerEnv: ExprEnv,
): ExprEnv {
  const next = new Map<ts.Symbol, ExprBinding>(callerEnv);
  fn.parameters.forEach((param, idx) => {
    const sym = ts.isIdentifier(param.name) ? checker.getSymbolAtLocation(param.name) : undefined;
    const arg = call.arguments[idx] ?? param.initializer;
    if (sym && arg) next.set(sym, { expr: arg, env: callerEnv });
  });
  return next;
}

function collectReturnExprs(body: ts.ConciseBody): ts.Expression[] {
  if (!ts.isBlock(body)) return [body];
  const out: ts.Expression[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionLike(node)) return;
    if (ts.isReturnStatement(node) && node.expression) out.push(node.expression);
    else ts.forEachChild(node, visit);
  };
  visit(body);
  return out;
}

function collectFromCall(
  call: ts.CallExpression,
  checker: ts.TypeChecker,
  out: EntryObj[],
  env: ExprEnv,
  s: Set<ts.Node>,
) {
  const fn = s.size < 4 ? resolveCalleeFn(call.expression, checker) : undefined;
  if (!fn?.body || s.has(fn) || fn.getSourceFile().isDeclarationFile) return;
  const nextEnv = bindCallParams(fn, call, checker, env);
  s.add(fn);
  try {
    for (const ret of collectReturnExprs(fn.body)) collectModuleObjects(ret, checker, out, nextEnv, s);
  } finally {
    s.delete(fn);
  }
}

function collectModuleId(expr: ts.Identifier, checker: ts.TypeChecker, out: EntryObj[], env: ExprEnv, s: Set<ts.Node>) {
  const sym = valueSymbol(expr, checker);
  const bound = sym ? env.get(sym) : undefined;
  if (bound) collectModuleObjects(bound.expr, checker, out, bound.env, s);
  else collectModuleObjects(constInit(sym), checker, out, env, s);
}

function collectCompound(expr: ts.Expression, checker: ts.TypeChecker, out: EntryObj[], env: ExprEnv, s: Set<ts.Node>) {
  if (ts.isArrayLiteralExpression(expr)) {
    expr.elements.forEach((el) => {
      collectModuleObjects(el, checker, out, env, s);
    });
  } else if (ts.isConditionalExpression(expr)) {
    collectModuleObjects(expr.whenTrue, checker, out, env, s);
    collectModuleObjects(expr.whenFalse, checker, out, env, s);
  } else if (ts.isCallExpression(expr)) {
    collectFromCall(expr, checker, out, env, s);
  } else if (ts.isIdentifier(expr)) {
    collectModuleId(expr, checker, out, env, s);
  }
}

function collectModuleObjects(
  raw: ts.Expression | undefined,
  checker: ts.TypeChecker,
  out: EntryObj[],
  env: ExprEnv = EMPTY_ENV,
  stack = new Set<ts.Node>(),
): void {
  if (!raw) return;
  const expr = unwrapValueExpr(raw);
  if (ts.isObjectLiteralExpression(expr)) {
    out.push({ obj: expr, env });
    return;
  }
  collectCompound(expr, checker, out, env, stack);
}

export function collectUiPluginModules(
  sf: ts.SourceFile,
  checker: ts.TypeChecker,
  isUiPluginCall: (call: ts.CallExpression) => boolean,
): SlotDeclaration[] {
  const objs: EntryObj[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && isUiPluginCall(node)) collectModuleObjects(node.arguments[1], checker, objs);
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return objs.map(({ obj, env }) => extractSlotDeclaration(obj, checker, env));
}
