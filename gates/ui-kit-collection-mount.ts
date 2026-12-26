import ts from "typescript";
import { add, lineOf, type Violation } from "./scan.ts";
import {
  functionFor,
  propertyName,
  resolveComponentStrings,
  symbolDeclaration,
  unwrapNode,
} from "./ui-component-values.ts";

const FORBIDDEN = new Set(["ui.table", "ui.log-viewer"]);

type MountContext = {
  readonly file: string;
  readonly checker: ts.TypeChecker;
  readonly out: Violation[];
  readonly wrappers: Map<ts.Node, readonly number[]>;
};

function mountName(expression: ts.Expression): string {
  if (ts.isIdentifier(expression)) return expression.text;
  if (ts.isPropertyAccessExpression(expression)) return expression.name.text;
  if (ts.isElementAccessExpression(expression) && ts.isStringLiteralLike(expression.argumentExpression))
    return expression.argumentExpression.text;
  return "";
}

function forbiddenId(node: ts.Expression | undefined, ctx: MountContext): string | undefined {
  return resolveComponentStrings(node, ctx.checker).find((id) => FORBIDDEN.has(id));
}

function report(node: ts.Node, ctx: MountContext, id: string): void {
  add(
    ctx.out,
    "ui-arch/page-collection-view",
    ctx.file,
    lineOf(node.getSourceFile(), node.getStart()),
    `Mount ui.collection-view instead of ${id} for page data collections`,
  );
}

function parameterIndexes(
  node: ts.Node,
  params: ReadonlyMap<ts.Declaration, number>,
  checker: ts.TypeChecker,
): number[] {
  const found = new Set<number>();
  const visit = (child: ts.Node): void => {
    if (ts.isIdentifier(child) && !(ts.isPropertyAccessExpression(child.parent) && child.parent.name === child)) {
      const declaration = symbolDeclaration(child, checker);
      const index = declaration ? params.get(declaration) : undefined;
      if (index !== undefined) found.add(index);
    }
    ts.forEachChild(child, visit);
  };
  visit(node);
  return [...found];
}

function wrapperParamIndexes(fn: ts.FunctionLikeDeclaration, ctx: MountContext): readonly number[] {
  const cached = ctx.wrappers.get(fn);
  if (cached) return cached;
  const params = new Map<ts.Declaration, number>();
  fn.parameters.forEach((param, index) => params.set(param, index));
  const found = new Set<number>();
  const scan = (child: ts.Node): void => {
    if (ts.isFunctionLike(child) && child !== fn) return;
    if (ts.isCallExpression(child)) {
      const name = mountName(child.expression);
      const arg =
        name === "component" ? child.arguments[0] : name === "renderComponent" ? componentIdArg(child) : undefined;
      if (arg) for (const index of parameterIndexes(arg, params, ctx.checker)) found.add(index);
    }
    ts.forEachChild(child, scan);
  };
  if (fn.body) scan(fn.body);
  const indexes = [...found];
  ctx.wrappers.set(fn, indexes);
  return indexes;
}

function componentIdArg(call: ts.CallExpression): ts.Expression | undefined {
  const first = call.arguments[0];
  const object = first ? unwrapNode(first) : undefined;
  if (!object || !ts.isObjectLiteralExpression(object)) return undefined;
  const property = object.properties.find(
    (item): item is ts.PropertyAssignment => ts.isPropertyAssignment(item) && propertyName(item.name) === "componentId",
  );
  return property?.initializer;
}

function checkRenderComponent(node: ts.CallExpression, ctx: MountContext): void {
  const id = forbiddenId(componentIdArg(node), ctx);
  if (id) report(node, ctx, id);
}

function checkWrapperCall(node: ts.CallExpression, ctx: MountContext): void {
  const fn = functionFor(node.expression, ctx.checker);
  if (!fn) return;
  for (const index of wrapperParamIndexes(fn, ctx)) {
    const id = forbiddenId(node.arguments[index], ctx);
    if (id) {
      report(node, ctx, id);
      return;
    }
  }
}

export function checkPageCollectionCall(
  node: ts.CallExpression,
  file: string,
  checker: ts.TypeChecker,
  out: Violation[],
  wrappers: Map<ts.Node, readonly number[]>,
): void {
  const ctx: MountContext = { file, checker, out, wrappers };
  const name = mountName(node.expression);
  if (name === "component") {
    const id = forbiddenId(node.arguments[0], ctx);
    if (id) report(node, ctx, id);
    return;
  }
  if (name === "renderComponent") {
    checkRenderComponent(node, ctx);
    return;
  }
  checkWrapperCall(node, ctx);
}
