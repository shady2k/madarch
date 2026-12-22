import ts from "typescript";
import { resolveConstDecl, unwrapExpr } from "./ui-component-ids.ts";
import { resolveObjects, type ResolvedObject } from "./ui-object-props.ts";

const CONTRACT_SPEC =
  /^@madarch\/contract-ui(?:\/|$)|(?:^|\/)packages\/contracts\/ui\/src\/(?:index|contribution)\.ts$/;
const CONTRACT_INDEX = "packages/contracts/ui/src/index.ts";
const WRAPPER_TYPES = /^(?:Extract|Readonly|Array|ReadonlyArray)$/;

export interface UiContractBindings {
  readonly uiPluginNames: Set<string>;
  readonly namespaceNames: Set<string>;
  readonly uiTokenTypes: Set<string>;
  readonly uiModuleTypes: Set<string>;
  readonly uiContributionTypes: Set<string>;
}

const emptyBindings = (): UiContractBindings => ({
  uiPluginNames: new Set(),
  namespaceNames: new Set(),
  uiTokenTypes: new Set(),
  uiModuleTypes: new Set(),
  uiContributionTypes: new Set(),
});

function recordNamedImport(el: ts.ImportSpecifier, b: UiContractBindings): void {
  const orig = (el.propertyName ?? el.name).text;
  const local = el.name.text;
  if (orig === "uiPlugin") b.uiPluginNames.add(local);
  else if (orig === "UiToken") b.uiTokenTypes.add(local);
  else if (orig === "UiModule") b.uiModuleTypes.add(local);
  else if (orig === "UiContribution") b.uiContributionTypes.add(local);
}

export function collectUiContractBindings(source: ts.SourceFile): UiContractBindings {
  const b = emptyBindings();
  for (const stmt of source.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
    if (!CONTRACT_SPEC.test(stmt.moduleSpecifier.text)) continue;
    const named = stmt.importClause?.namedBindings;
    if (!named) continue;
    if (ts.isNamespaceImport(named)) b.namespaceNames.add(named.name.text);
    else
      named.elements.forEach((el) => {
        recordNamedImport(el, b);
      });
  }
  return b;
}

function matchesTypeName(t: ts.TypeReferenceNode, allowed: ReadonlySet<string>, ns: ReadonlySet<string>): boolean {
  const name = t.typeName;
  if (ts.isIdentifier(name)) {
    if (allowed.has(name.text)) return true;
    return WRAPPER_TYPES.test(name.text) && !!t.typeArguments?.some((a) => matchesTypeRef(a, allowed, ns));
  }
  return ts.isIdentifier(name.left) && ns.has(name.left.text) && allowed.has(name.right.text);
}

export function matchesTypeRef(
  t: ts.TypeNode | undefined,
  allowed: ReadonlySet<string>,
  ns: ReadonlySet<string>,
): boolean {
  if (!t) return false;
  if (ts.isParenthesizedTypeNode(t) || ts.isTypeOperatorNode(t)) return matchesTypeRef(t.type, allowed, ns);
  if (ts.isArrayTypeNode(t)) return matchesTypeRef(t.elementType, allowed, ns);
  if (ts.isUnionTypeNode(t)) return t.types.some((item) => matchesTypeRef(item, allowed, ns));
  return ts.isTypeReferenceNode(t) && matchesTypeName(t, allowed, ns);
}

function isNsMember(expr: ts.Expression, ns: ReadonlySet<string>, member: string): boolean {
  return (
    ts.isPropertyAccessExpression(expr) &&
    ts.isIdentifier(expr.expression) &&
    ns.has(expr.expression.text) &&
    expr.name.text === member
  );
}

function isUiPluginCallee(
  raw: ts.Expression,
  b: UiContractBindings,
  checker: ts.TypeChecker,
  active = new Set<ts.Node>(),
): boolean {
  const expr = unwrapExpr(raw);
  if (active.has(expr)) return false;
  active.add(expr);
  try {
    if (isNsMember(expr, b.namespaceNames, "uiPlugin")) return true;
    if (!ts.isIdentifier(expr)) return false;
    if (b.uiPluginNames.has(expr.text)) return true;
    const init = resolveConstDecl(expr, checker)?.initializer;
    return init ? isUiPluginCallee(init, b, checker, active) : false;
  } finally {
    active.delete(expr);
  }
}

const isTypedExpr = (e: ts.Expression, allowed: ReadonlySet<string>, ns: ReadonlySet<string>): boolean =>
  (ts.isAsExpression(e) || ts.isSatisfiesExpression(e)) && matchesTypeRef(e.type, allowed, ns);

function declIsUiToken(decl: ts.Declaration | undefined, b: UiContractBindings): boolean {
  if (!decl || !(ts.isVariableDeclaration(decl) || ts.isParameter(decl))) return false;
  if (matchesTypeRef(decl.type, b.uiTokenTypes, b.namespaceNames)) return true;
  return (
    ts.isVariableDeclaration(decl) &&
    !!decl.initializer &&
    isTypedExpr(decl.initializer, b.uiTokenTypes, b.namespaceNames)
  );
}

function isUiTokenExpr(raw: ts.Expression, b: UiContractBindings, checker: ts.TypeChecker): boolean {
  if (isTypedExpr(raw, b.uiTokenTypes, b.namespaceNames)) return true;
  const expr = unwrapExpr(raw);
  return ts.isIdentifier(expr) && declIsUiToken(checker.getSymbolAtLocation(expr)?.valueDeclaration, b);
}

const isProvideCallee = (e: ts.Expression): boolean =>
  (ts.isPropertyAccessExpression(e) && e.name.text === "provide") || (ts.isIdentifier(e) && e.text === "provide");

export function isRegistrationCall(
  call: ts.CallExpression,
  file: string,
  b: UiContractBindings,
  checker: ts.TypeChecker,
): boolean {
  const [tok, mod] = call.arguments;
  if (!tok || !mod) return false;
  if (isUiPluginCallee(call.expression, b, checker)) return true;
  if (file === CONTRACT_INDEX || !isProvideCallee(call.expression)) return false;
  return isUiTokenExpr(tok, b, checker) || isTypedExpr(mod, b.uiModuleTypes, b.namespaceNames);
}

interface ModuleResolution {
  readonly objects: readonly ResolvedObject[];
  readonly unresolved: boolean;
}

function resolveArray(arr: ts.ArrayLiteralExpression, checker: ts.TypeChecker, active: Set<ts.Node>): ModuleResolution {
  const parts = arr.elements.map((el) => resolveModules(ts.isSpreadElement(el) ? el.expression : el, checker, active));
  return { objects: parts.flatMap((p) => p.objects), unresolved: parts.some((p) => p.unresolved) };
}

function resolveModuleNode(node: ts.Expression, checker: ts.TypeChecker, active: Set<ts.Node>): ModuleResolution {
  if (ts.isArrayLiteralExpression(node)) return resolveArray(node, checker, active);
  if (ts.isIdentifier(node)) {
    const init = resolveConstDecl(node, checker)?.initializer;
    return init ? resolveModules(init, checker, active) : { objects: [], unresolved: true };
  }
  if (ts.isConditionalExpression(node)) {
    const a = resolveModules(node.whenTrue, checker, active);
    const b = resolveModules(node.whenFalse, checker, active);
    return { objects: [...a.objects, ...b.objects], unresolved: a.unresolved || b.unresolved };
  }
  active.delete(node);
  const objs = resolveObjects(node, checker, active);
  return { objects: objs ?? [], unresolved: !objs };
}

export function resolveModules(
  raw: ts.Expression,
  checker: ts.TypeChecker,
  active = new Set<ts.Node>(),
): ModuleResolution {
  const node = unwrapExpr(raw);
  if (active.has(node)) return { objects: [], unresolved: true };
  active.add(node);
  try {
    return resolveModuleNode(node, checker, active);
  } finally {
    active.delete(node);
  }
}
