import path from "node:path";
import ts from "typescript";
import { objectProperty, staticStrings } from "./ui-static-values.ts";

export interface ContractSymbol {
  readonly pkg: string;
  readonly name: string;
  readonly key: string;
  readonly type: ts.Type;
  readonly members: ReadonlySet<string>;
  readonly open: boolean;
}

export interface TypeInfo {
  readonly members: ReadonlySet<string>;
  readonly open: boolean;
}

interface PluginIndexCtx {
  readonly program: ts.Program;
  readonly checker: ts.TypeChecker;
  readonly root: string;
  readonly resolve: (sym: ts.Symbol | undefined) => ContractSymbol | undefined;
  readonly components: Map<string, readonly ContractSymbol[]>;
  readonly resolveUrl: (indexFile: string, expr: ts.Expression | undefined, checker: ts.TypeChecker) => string | null;
}

const joinRelative = (indexFile: string, rel: string): string =>
  path.posix.normalize(path.posix.join(path.posix.dirname(indexFile), rel));

function unwrapUrlExpr(expr: ts.Expression, checker: ts.TypeChecker): ts.Expression | undefined {
  if (ts.isIdentifier(expr)) {
    const decl = checker.getSymbolAtLocation(expr)?.valueDeclaration;
    return decl && ts.isVariableDeclaration(decl) ? decl.initializer : undefined;
  }
  if (ts.isPropertyAccessExpression(expr) && expr.name.text === "pathname") return expr.expression;
  return undefined;
}

export function resolveUrlEntry(
  indexFile: string,
  expr: ts.Expression | undefined,
  checker: ts.TypeChecker,
): string | null {
  if (!expr) return null;
  if (ts.isStringLiteralLike(expr)) return joinRelative(indexFile, expr.text);
  const inner = unwrapUrlExpr(expr, checker);
  if (inner) return resolveUrlEntry(indexFile, inner, checker);
  const arg = ts.isNewExpression(expr) ? expr.arguments?.[0] : undefined;
  return arg && ts.isStringLiteralLike(arg) ? joinRelative(indexFile, arg.text) : null;
}

function unwrapAlias(sym: ts.Symbol, checker: ts.TypeChecker): ts.Symbol {
  return sym.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(sym) : sym;
}

function contractRefs(
  nodes: readonly ts.TypeNode[],
  checker: ts.TypeChecker,
  resolve: (sym: ts.Symbol | undefined) => ContractSymbol | undefined,
): ContractSymbol[] {
  const out: ContractSymbol[] = [];
  for (const node of nodes) {
    if (!ts.isTypeReferenceNode(node)) return [];
    const sym = resolve(checker.getSymbolAtLocation(node.typeName));
    if (sym?.pkg !== "@madarch/contract-ui") return [];
    out.push(sym);
  }
  return out;
}

function extractPropsFromParam(
  paramType: ts.TypeNode | undefined,
  checker: ts.TypeChecker,
  resolve: (sym: ts.Symbol | undefined) => ContractSymbol | undefined,
): ContractSymbol[] {
  if (!paramType || !ts.isTypeReferenceNode(paramType)) return [];
  const wrapper = resolve(checker.getSymbolAtLocation(paramType.typeName));
  if (wrapper?.key !== "@madarch/contract-ui::UiReactComponentProps") return [];
  const arg = paramType.typeArguments?.[0];
  if (!arg) return [];
  return contractRefs(ts.isUnionTypeNode(arg) ? arg.types : [arg], checker, resolve);
}

function defaultExportProps(entryRel: string, ctx: PluginIndexCtx): ContractSymbol[] {
  const sf = ctx.program.getSourceFile(path.resolve(ctx.root, entryRel));
  const modSym = sf ? ctx.checker.getSymbolAtLocation(sf) : undefined;
  const def = modSym ? ctx.checker.getExportsOfModule(modSym).find((s) => s.name === "default") : undefined;
  const decl = def ? unwrapAlias(def, ctx.checker).valueDeclaration : undefined;
  if (!decl || !ts.isFunctionLike(decl)) return [];
  return extractPropsFromParam(decl.parameters[0]?.type, ctx.checker, ctx.resolve);
}

function recordComponent(node: ts.ObjectLiteralExpression, rel: string, ctx: PluginIndexCtx): void {
  const entry = ctx.resolveUrl(rel, objectProperty(node, "entry"), ctx.checker);
  const props = entry ? defaultExportProps(entry, ctx) : [];
  if (props.length === 0) return;
  for (const id of staticStrings(objectProperty(node, "componentId"), ctx.checker)) ctx.components.set(id, props);
}

export function scanPluginIndex(
  sf: ts.SourceFile,
  rel: string,
  ctx: PluginIndexCtx,
): { hasTheme: boolean; hasOther: boolean } {
  let hasTheme = false;
  let hasOther = false;
  const visit = (node: ts.Node): void => {
    if (ts.isObjectLiteralExpression(node)) {
      const slots = staticStrings(objectProperty(node, "slot"), ctx.checker);
      if (slots.includes("theme")) hasTheme = true;
      if (slots.some((s) => s !== "theme")) hasOther = true;
      if (slots.includes("component")) recordComponent(node, rel, ctx);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return { hasTheme, hasOther };
}

function hasDecl(sym: ts.Symbol | undefined, decls: ReadonlySet<ts.Declaration>): boolean {
  return Boolean(sym?.declarations?.some((d) => decls.has(d)));
}

function bindingKey(decl: ts.BindingElement, fallback: string): string {
  return decl.propertyName && ts.isIdentifier(decl.propertyName) ? decl.propertyName.text : fallback;
}

function isDestructuredComponent(id: ts.Identifier, checker: ts.TypeChecker, decls: ReadonlySet<ts.Declaration>) {
  const decl = checker.getSymbolAtLocation(id)?.valueDeclaration;
  if (!decl || !ts.isBindingElement(decl) || !ts.isObjectBindingPattern(decl.parent)) return false;
  const init = ts.isVariableDeclaration(decl.parent.parent) ? decl.parent.parent.initializer : undefined;
  if (!init || bindingKey(decl, id.text) !== "component") return false;
  return hasDecl(checker.getPropertyOfType(checker.getTypeAtLocation(init), "component"), decls);
}

export function isSdkCall(
  node: ts.CallExpression,
  checker: ts.TypeChecker,
  decls: ReadonlySet<ts.Declaration>,
): boolean {
  if (decls.size === 0) return false;
  const callee = node.expression;
  if (ts.isPropertyAccessExpression(callee) && callee.name.text === "component") {
    return hasDecl(checker.getSymbolAtLocation(callee), decls);
  }
  if (ts.isElementAccessExpression(callee) && ts.isStringLiteralLike(callee.argumentExpression)) {
    if (callee.argumentExpression.text !== "component") return false;
    return hasDecl(checker.getPropertyOfType(checker.getTypeAtLocation(callee.expression), "component"), decls);
  }
  return ts.isIdentifier(callee) && isDestructuredComponent(callee, checker, decls);
}
