import ts from "typescript";

export interface PackageRoots {
  readonly ownRefs: ReadonlySet<ts.Symbol>;
  readonly ownRootParams: ReadonlySet<ts.Symbol>;
  readonly compVars: ReadonlySet<ts.Symbol>;
}
export interface CallSite {
  readonly positional: readonly ts.Expression[];
  readonly named: ReadonlyMap<string, ts.Expression>;
}
export interface HookBinding {
  readonly consumer: ts.Symbol;
  readonly hook: ts.Symbol;
  readonly prop: string;
}
export interface ParamTarget {
  readonly sym: ts.Symbol;
  readonly kind: "pos" | "prop";
  readonly index: number;
  readonly prop: string;
}
export interface RootGraph {
  readonly refs: Set<ts.Symbol>;
  readonly ownRefs: Set<ts.Symbol>;
  readonly ownRootParams: Set<ts.Symbol>;
  readonly compVars: Set<ts.Symbol>;
  readonly exported: ReadonlySet<ts.Symbol>;
  readonly escaped: Set<ts.Symbol>;
  readonly fns: Map<ts.Symbol, readonly ParamTarget[]>;
  readonly calls: Map<ts.Symbol, CallSite[]>;
  readonly hookReturns: Map<ts.Symbol, Map<string, ts.Symbol>>;
  readonly hookBindings: HookBinding[];
}

type ExprPred = (e: ts.Expression, c: ts.TypeChecker, r: PackageRoots) => boolean;
const unwrapAlias = (sym: ts.Symbol, checker: ts.TypeChecker): ts.Symbol =>
  sym.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(sym) : sym;

export function symAt(node: ts.Node, checker: ts.TypeChecker): ts.Symbol | undefined {
  const sym = checker.getSymbolAtLocation(node);
  return sym ? unwrapAlias(sym, checker) : undefined;
}

function returnedPropTarget(prop: ts.ObjectLiteralElementLike, checker: ts.TypeChecker) {
  if (ts.isShorthandPropertyAssignment(prop)) {
    const raw = checker.getShorthandAssignmentValueSymbol(prop);
    return raw ? { name: prop.name.text, sym: unwrapAlias(raw, checker) } : undefined;
  }
  if (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name) && ts.isIdentifier(prop.initializer)) {
    const sym = symAt(prop.initializer, checker);
    return sym ? { name: prop.name.text, sym } : undefined;
  }
  return undefined;
}

function collectObjectReturn(expr: ts.Expression | undefined, checker: ts.TypeChecker, props: Map<string, ts.Symbol>) {
  if (!expr || !ts.isObjectLiteralExpression(expr)) return;
  for (const prop of expr.properties) {
    const entry = returnedPropTarget(prop, checker);
    if (entry) props.set(entry.name, entry.sym);
  }
}

export function recordReturnedProps(
  fn: ts.FunctionLikeDeclaration,
  fnSym: ts.Symbol,
  g: RootGraph,
  checker: ts.TypeChecker,
): void {
  if (!fn.body || !ts.isBlock(fn.body)) return;
  const props = new Map<string, ts.Symbol>();
  for (const stmt of fn.body.statements) {
    if (ts.isReturnStatement(stmt)) collectObjectReturn(stmt.expression, checker, props);
  }
  if (props.size > 0) g.hookReturns.set(fnSym, props);
}

function hookCallSymbol(decl: ts.VariableDeclaration, checker: ts.TypeChecker): ts.Symbol | undefined {
  const init = decl.initializer;
  if (!init || !ts.isCallExpression(init) || !ts.isIdentifier(init.expression)) return undefined;
  return symAt(init.expression, checker);
}

function bindingPropName(el: ts.BindingElement, name: ts.Identifier): string {
  return el.propertyName && ts.isIdentifier(el.propertyName) ? el.propertyName.text : name.text;
}

export function recordHookBinding(decl: ts.VariableDeclaration, checker: ts.TypeChecker, g: RootGraph): void {
  const hook = ts.isObjectBindingPattern(decl.name) ? hookCallSymbol(decl, checker) : undefined;
  if (!hook || !ts.isObjectBindingPattern(decl.name)) return;
  for (const el of decl.name.elements) {
    if (!ts.isIdentifier(el.name)) continue;
    const consumer = symAt(el.name, checker);
    if (consumer) g.hookBindings.push({ consumer, hook, prop: bindingPropName(el, el.name) });
  }
}

function argsForTarget(target: ParamTarget, sites: readonly CallSite[]): ts.Expression[] | undefined {
  const args: ts.Expression[] = [];
  for (const site of sites) {
    const arg = target.kind === "pos" ? site.positional[target.index] : site.named.get(target.prop);
    if (!arg) return undefined;
    args.push(arg);
  }
  return args.length > 0 ? args : undefined;
}

function propagateHooks(g: RootGraph): boolean {
  let changed = false;
  for (const { consumer, hook, prop } of g.hookBindings) {
    const returned = g.hookReturns.get(hook)?.get(prop);
    if (returned && g.ownRefs.has(consumer) && !g.ownRefs.has(returned)) {
      g.ownRefs.add(returned);
      changed = true;
    }
  }
  return changed;
}

function checkParamTarget(
  target: ParamTarget,
  args: readonly ts.Expression[],
  g: RootGraph,
  checker: ts.TypeChecker,
  isRef: ExprPred,
  isRoot: ExprPred,
): boolean {
  let changed = false;
  if (!g.ownRefs.has(target.sym) && args.every((a) => isRef(a, checker, g))) {
    g.ownRefs.add(target.sym);
    changed = true;
  }
  if (!g.ownRootParams.has(target.sym) && args.every((a) => isRoot(a, checker, g))) {
    g.ownRootParams.add(target.sym);
    changed = true;
  }
  return changed;
}

function propagateFnEntry(
  fnSym: ts.Symbol,
  params: readonly ParamTarget[],
  g: RootGraph,
  checker: ts.TypeChecker,
  isRef: ExprPred,
  isRoot: ExprPred,
): boolean {
  if (g.exported.has(fnSym) || g.escaped.has(fnSym)) return false;
  const sites = g.calls.get(fnSym);
  if (!sites?.length) return false;
  let changed = false;
  for (const target of params) {
    const args = argsForTarget(target, sites);
    if (args && checkParamTarget(target, args, g, checker, isRef, isRoot)) changed = true;
  }
  return changed;
}

export function propagateRoots(g: RootGraph, checker: ts.TypeChecker, isRef: ExprPred, isRoot: ExprPred): PackageRoots {
  for (let i = 0; i < 5; i++) {
    let changed = propagateHooks(g);
    for (const [fnSym, params] of g.fns) {
      if (propagateFnEntry(fnSym, params, g, checker, isRef, isRoot)) changed = true;
    }
    if (!changed) break;
  }
  return g;
}
