import ts from "typescript";
import { objectProperty, staticStrings } from "./ui-static-values.ts";

export interface SlotDeclaration {
  readonly node: ts.ObjectLiteralExpression;
  readonly slots: readonly string[];
  readonly componentIds: readonly string[];
  readonly rootComponentIds: readonly string[];
  readonly entry: ts.Expression | undefined;
}

export const resolveIds = (expr: ts.Expression | undefined, checker: ts.TypeChecker): string[] =>
  staticStrings(expr, checker);

function entryProperty(node: ts.ObjectLiteralExpression): ts.Expression | undefined {
  const direct = objectProperty(node, "entry");
  if (direct) return direct;
  const shorthand = node.properties.find(
    (item): item is ts.ShorthandPropertyAssignment =>
      ts.isShorthandPropertyAssignment(item) && item.name.text === "entry",
  );
  return shorthand?.name;
}

export function extractSlotDeclaration(node: ts.ObjectLiteralExpression, checker: ts.TypeChecker): SlotDeclaration {
  return {
    node,
    slots: resolveIds(objectProperty(node, "slot"), checker),
    componentIds: resolveIds(objectProperty(node, "componentId"), checker),
    rootComponentIds: resolveIds(objectProperty(node, "rootComponentId"), checker),
    entry: entryProperty(node),
  };
}

function unwrapValueExpr(expr: ts.Expression): ts.Expression {
  if (
    ts.isParenthesizedExpression(expr) ||
    ts.isAsExpression(expr) ||
    ts.isSatisfiesExpression(expr) ||
    ts.isNonNullExpression(expr) ||
    ts.isSpreadElement(expr)
  ) {
    return unwrapValueExpr(expr.expression);
  }
  return expr;
}

function resolveIdentifierInit(expr: ts.Identifier, checker: ts.TypeChecker, seen: Set<ts.Symbol>) {
  const sym = checker.getSymbolAtLocation(expr);
  if (!sym || seen.has(sym)) return undefined;
  seen.add(sym);
  const decl = sym.valueDeclaration;
  return decl && ts.isVariableDeclaration(decl) ? decl.initializer : undefined;
}

function collectModuleObjects(
  raw: ts.Expression | undefined,
  checker: ts.TypeChecker,
  out: ts.ObjectLiteralExpression[],
  seen = new Set<ts.Symbol>(),
): void {
  if (!raw) return;
  const expr = unwrapValueExpr(raw);
  if (ts.isObjectLiteralExpression(expr)) {
    out.push(expr);
    return;
  }
  if (ts.isArrayLiteralExpression(expr)) {
    for (const el of expr.elements) collectModuleObjects(el, checker, out, seen);
    return;
  }
  if (ts.isConditionalExpression(expr)) {
    collectModuleObjects(expr.whenTrue, checker, out, seen);
    collectModuleObjects(expr.whenFalse, checker, out, seen);
    return;
  }
  if (ts.isIdentifier(expr)) {
    collectModuleObjects(resolveIdentifierInit(expr, checker, seen), checker, out, seen);
  }
}

export function collectUiPluginModules(
  sf: ts.SourceFile,
  checker: ts.TypeChecker,
  isUiPluginCall: (call: ts.CallExpression) => boolean,
): SlotDeclaration[] {
  const objs: ts.ObjectLiteralExpression[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && isUiPluginCall(node)) {
      collectModuleObjects(node.arguments[1], checker, objs);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return objs.map((obj) => extractSlotDeclaration(obj, checker));
}
