import ts from "typescript";

export type BranchTag = { readonly fork: number; readonly arm: 0 | 1 };
export type BranchPath = readonly BranchTag[];
export type ForkAlloc = () => number;
export type SafeArgCheck = (call: ts.CallExpression, arg: ts.Expression) => boolean;

export const createForkAlloc = (): ForkAlloc => {
  let next = 0;
  return () => ++next;
};

export const areExclusive = (a: BranchPath, b: BranchPath): boolean =>
  a.some((tagA) => b.some((tagB) => tagA.fork === tagB.fork && tagA.arm !== tagB.arm));

const OBJECT_MUTATORS = new Set(["assign", "defineProperty", "defineProperties", "setPrototypeOf"]);
const REFLECT_MUTATORS = new Set(["set", "defineProperty", "deleteProperty", "setPrototypeOf"]);
const ARRAY_MUTATORS = new Set(["push", "pop", "shift", "unshift", "splice", "sort", "reverse", "fill", "copyWithin"]);
const K = ts.SyntaxKind;
const isAssignOp = (kind: ts.SyntaxKind): boolean => kind >= K.FirstAssignment && kind <= K.LastAssignment;

function unwrapUp(node: ts.Expression): ts.Expression {
  let cur = node;
  while (
    ts.isParenthesizedExpression(cur.parent) ||
    ts.isAsExpression(cur.parent) ||
    ts.isSatisfiesExpression(cur.parent) ||
    ts.isNonNullExpression(cur.parent)
  ) {
    cur = cur.parent;
  }
  return cur;
}

const isContainerParent = (p: ts.Node): boolean =>
  ts.isArrayLiteralExpression(p) ||
  ts.isObjectLiteralExpression(p) ||
  ts.isSpreadElement(p) ||
  ts.isSpreadAssignment(p);

function stepDestructure(cur: ts.Node): ts.Node | undefined {
  const p = cur.parent;
  if (ts.isPropertyAssignment(p)) return p.initializer === cur ? p.parent : undefined;
  if (ts.isShorthandPropertyAssignment(p)) return p.name === cur ? p.parent : undefined;
  return isContainerParent(p) ? p : undefined;
}

function isDestructuringTarget(node: ts.Node): boolean {
  let cur: ts.Node | undefined = node;
  while (cur) {
    const p = cur.parent;
    if (ts.isBinaryExpression(p) && p.operatorToken.kind === K.EqualsToken && p.left === cur) return true;
    cur = stepDestructure(cur);
  }
  return false;
}

const isUnaryWrite = (p: ts.Node): boolean =>
  ts.isDeleteExpression(p) ||
  ts.isPostfixUnaryExpression(p) ||
  (ts.isPrefixUnaryExpression(p) && (p.operator === K.PlusPlusToken || p.operator === K.MinusMinusToken));

const isLoopTarget = (p: ts.Node, t: ts.Node): boolean =>
  (ts.isForInStatement(p) || ts.isForOfStatement(p)) && p.initializer === t;

const isDirectWrite = (t: ts.Expression): boolean =>
  (ts.isBinaryExpression(t.parent) && isAssignOp(t.parent.operatorToken.kind) && t.parent.left === t) ||
  isUnaryWrite(t.parent) ||
  isLoopTarget(t.parent, t) ||
  isDestructuringTarget(t);

function isMutatingMethodCall(access: ts.PropertyAccessExpression | ts.ElementAccessExpression): boolean {
  const up = unwrapUp(access);
  if (!ts.isCallExpression(up.parent) || up.parent.expression !== up) return false;
  if (ts.isPropertyAccessExpression(access)) return ARRAY_MUTATORS.has(access.name.text);
  return ts.isStringLiteralLike(access.argumentExpression) && ARRAY_MUTATORS.has(access.argumentExpression.text);
}

const isStaticCall = (call: ts.CallExpression, obj: string, methods: ReadonlySet<string>): boolean =>
  ts.isPropertyAccessExpression(call.expression) &&
  ts.isIdentifier(call.expression.expression) &&
  call.expression.expression.text === obj &&
  methods.has(call.expression.name.text);

function isBenignCallArg(call: ts.CallExpression, arg: ts.Expression, isSafeArg?: SafeArgCheck): boolean {
  if (isStaticCall(call, "Object", OBJECT_MUTATORS)) return call.arguments[0] !== arg;
  if (isStaticCall(call, "Reflect", REFLECT_MUTATORS)) return false;
  if (isStaticCall(call, "Object", new Set(["freeze"])) || isStaticCall(call, "Array", new Set(["isArray"])))
    return true;
  return isSafeArg ? isSafeArg(call, arg) : false;
}

function isMemberMutated(ref: ts.Expression): boolean {
  let cur = unwrapUp(ref);
  while (ts.isPropertyAccessExpression(cur.parent) || ts.isElementAccessExpression(cur.parent)) {
    const access = cur.parent;
    if (access.expression !== cur) break;
    if (isDirectWrite(unwrapUp(access)) || isMutatingMethodCall(access)) return true;
    cur = unwrapUp(access);
  }
  return false;
}

function isRefMutatedOrEscaped(ref: ts.Identifier, isSafeArg?: SafeArgCheck): boolean {
  const target = unwrapUp(ref);
  if (isDirectWrite(target) || isMemberMutated(ref)) return true;
  const p = target.parent;
  if (ts.isCallExpression(p) && p.arguments.includes(target)) return !isBenignCallArg(p, target, isSafeArg);
  return ts.isReturnStatement(p) || ts.isExportAssignment(p);
}

function isExportedDecl(decl: ts.VariableDeclaration, sym: ts.Symbol, source: ts.SourceFile): boolean {
  const stmt = ts.isVariableDeclarationList(decl.parent) ? decl.parent.parent : undefined;
  if (stmt && ts.canHaveModifiers(stmt) && ts.getModifiers(stmt)?.some((m) => m.kind === K.ExportKeyword)) return true;
  return source.statements.some(
    (s) =>
      ts.isExportDeclaration(s) &&
      !!s.exportClause &&
      ts.isNamedExports(s.exportClause) &&
      s.exportClause.elements.some((el) => (el.propertyName ?? el.name).text === sym.name),
  );
}

const isTypeOrPropName = (id: ts.Identifier): boolean =>
  (ts.isPropertyAccessExpression(id.parent) && id.parent.name === id) ||
  (ts.isPropertyAssignment(id.parent) && id.parent.name === id) ||
  !!ts.findAncestor(id, ts.isTypeNode);

function collectRefs(source: ts.SourceFile, targets: ReadonlySet<ts.Symbol>, checker: ts.TypeChecker): ts.Identifier[] {
  const refs: ts.Identifier[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && !isTypeOrPropName(node)) {
      const sym = checker.getSymbolAtLocation(node);
      if (sym && targets.has(sym)) refs.push(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return refs;
}

function expandAliases(
  refs: readonly ts.Identifier[],
  tracked: Set<ts.Symbol>,
  names: Set<ts.Node>,
  checker: ts.TypeChecker,
): boolean {
  let added = false;
  for (const ref of refs) {
    const target = unwrapUp(ref);
    const p = target.parent;
    if (!ts.isVariableDeclaration(p) || p.initializer !== target || !ts.isIdentifier(p.name)) continue;
    const sym = checker.getSymbolAtLocation(p.name);
    if (sym && !tracked.has(sym)) {
      tracked.add(sym);
      names.add(p.name);
      added = true;
    }
  }
  return added;
}

export function isImmutableConst(
  decl: ts.VariableDeclaration,
  checker: ts.TypeChecker,
  isSafeArg?: SafeArgCheck,
): boolean {
  if (!(decl.parent.flags & ts.NodeFlags.Const) || !ts.isIdentifier(decl.name)) return false;
  const rootSym = checker.getSymbolAtLocation(decl.name);
  const source = decl.getSourceFile();
  if (!rootSym || isExportedDecl(decl, rootSym, source)) return false;
  const tracked = new Set<ts.Symbol>([rootSym]);
  const names = new Set<ts.Node>([decl.name]);
  let refs = collectRefs(source, tracked, checker);
  while (expandAliases(refs, tracked, names, checker)) refs = collectRefs(source, tracked, checker);
  return refs.every((ref) => names.has(ref) || !isRefMutatedOrEscaped(ref, isSafeArg));
}
