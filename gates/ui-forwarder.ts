import ts from "typescript";
import { resolveConstDecl, unwrapExpr } from "./ui-component-ids.ts";
import type { ResolvedObject } from "./ui-object-props.ts";
import { matchesTypeRef, type UiContractBindings } from "./ui-registration.ts";

const WEB_ASSET_ADAPTER = "plugins/interface/web/src/ui-assets.ts";

function isModParam(expr: ts.Expression, modParams: ReadonlySet<ts.Node>, checker: ts.TypeChecker): boolean {
  const inner = unwrapExpr(expr);
  if (!ts.isIdentifier(inner)) return false;
  const decl = checker.getSymbolAtLocation(inner)?.valueDeclaration;
  return !!decl && modParams.has(decl);
}

function isSlotEqualsComponent(cond: ts.Expression, modParams: ReadonlySet<ts.Node>, checker: ts.TypeChecker): boolean {
  const expr = unwrapExpr(cond);
  if (!ts.isBinaryExpression(expr)) return false;
  const kind = expr.operatorToken.kind;
  if (kind !== ts.SyntaxKind.EqualsEqualsEqualsToken && kind !== ts.SyntaxKind.EqualsEqualsToken) return false;
  const isSlot = (n: ts.Expression) =>
    ts.isPropertyAccessExpression(n) && n.name.text === "slot" && isModParam(n.expression, modParams, checker);
  const isComp = (n: ts.Expression) => ts.isStringLiteralLike(n) && n.text === "component";
  return (isSlot(expr.left) && isComp(expr.right)) || (isComp(expr.left) && isSlot(expr.right));
}

function isDescendant(node: ts.Node, root: ts.Node): boolean {
  for (let cur: ts.Node = node; !ts.isSourceFile(cur); cur = cur.parent) {
    if (cur === root) return true;
  }
  return node === root;
}

function matchesComponentBranch(
  cur: ts.Node,
  node: ts.Node,
  modParams: ReadonlySet<ts.Node>,
  checker: ts.TypeChecker,
): boolean {
  if (ts.isConditionalExpression(cur)) {
    return isSlotEqualsComponent(cur.condition, modParams, checker) && isDescendant(node, cur.whenTrue);
  }
  return (
    ts.isIfStatement(cur) &&
    isSlotEqualsComponent(cur.expression, modParams, checker) &&
    isDescendant(node, cur.thenStatement)
  );
}

function inComponentSlotBranch(
  node: ts.Node,
  fn: ts.SignatureDeclaration,
  modParams: ReadonlySet<ts.Node>,
  checker: ts.TypeChecker,
): boolean {
  for (let cur: ts.Node = node.parent; cur !== fn; cur = cur.parent) {
    if (matchesComponentBranch(cur, node, modParams, checker)) return true;
    if (ts.isSourceFile(cur)) return false;
  }
  return false;
}

function checkForwardCond(
  expr: ts.ConditionalExpression,
  inCompBranch: boolean,
  modParams: ReadonlySet<ts.Node>,
  checker: ts.TypeChecker,
  active: Set<ts.Node>,
): boolean {
  const okTrue = forwardsComponentId(expr.whenTrue, inCompBranch, modParams, checker, active);
  if (inCompBranch && isSlotEqualsComponent(expr.condition, modParams, checker)) return okTrue;
  return okTrue && forwardsComponentId(expr.whenFalse, inCompBranch, modParams, checker, active);
}

function checkForwardIdent(
  expr: ts.Identifier,
  inCompBranch: boolean,
  modParams: ReadonlySet<ts.Node>,
  checker: ts.TypeChecker,
  active: Set<ts.Node>,
): boolean {
  const decl = resolveConstDecl(expr, checker);
  return decl?.initializer ? forwardsComponentId(decl.initializer, inCompBranch, modParams, checker, active) : false;
}

function forwardsComponentId(
  raw: ts.Expression,
  inCompBranch: boolean,
  modParams: ReadonlySet<ts.Node>,
  checker: ts.TypeChecker,
  active = new Set<ts.Node>(),
): boolean {
  const expr = unwrapExpr(raw);
  if (active.has(expr)) return false;
  active.add(expr);
  try {
    if (ts.isPropertyAccessExpression(expr)) {
      return expr.name.text === "componentId" && isModParam(expr.expression, modParams, checker);
    }
    if (ts.isIdentifier(expr)) return checkForwardIdent(expr, inCompBranch, modParams, checker, active);
    if (ts.isConditionalExpression(expr)) return checkForwardCond(expr, inCompBranch, modParams, checker, active);
    return false;
  } finally {
    active.delete(expr);
  }
}

export function isContributionForwarder(
  node: ts.ObjectLiteralExpression,
  resolved: ResolvedObject,
  file: string,
  b: UiContractBindings,
  checker: ts.TypeChecker,
): boolean {
  if (file !== WEB_ASSET_ADAPTER || !resolved.hasUrl || resolved.componentId.kind !== "exprs") return false;
  const fn = ts.findAncestor(node, ts.isFunctionLike);
  if (!fn || !matchesTypeRef(fn.type, b.uiContributionTypes, b.namespaceNames)) return false;
  const modParams = new Set<ts.Node>(
    fn.parameters.filter((p) => matchesTypeRef(p.type, b.uiModuleTypes, b.namespaceNames)),
  );
  if (modParams.size === 0) return false;
  const inComp = inComponentSlotBranch(node, fn, modParams, checker);
  return resolved.componentId.exprs.every((e) => forwardsComponentId(e, inComp, modParams, checker));
}
