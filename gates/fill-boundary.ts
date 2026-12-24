import path from "node:path";
import ts from "typescript";
import { checkFillImport, isFillPath, isGraphDependency, isCompositionPath } from "./fill-dependencies.ts";
import { add, lineOf, loadTsOptions, parseTs } from "./scan.ts";
import type { Violation } from "./scan.ts";
import { hasEntityIdShape, isIdDeclaration, isJoinCall } from "./fill-id.ts";
import { initializers, knownStrings, literalStrings, propertyName, resolveSymbol } from "./fill-values.ts";

import { collectKinds, collectRelations, hasOwnerKinds } from "./fill-ownership.ts";

type Context = {
  root: string;
  relations: ReadonlySet<string>;
  checker: ts.TypeChecker;
  kinds: ReadonlySet<string>;
  program: ts.Program;
  report: (node: ts.Node, message: string) => void;
};

function producesValues(checker: ts.TypeChecker, value: ts.Expression): string[] {
  const type = checker.getTypeAtLocation(value);
  const alternatives = type.isUnion() ? type.types : [type];
  return [
    ...new Set([
      ...alternatives.flatMap((t) => literalStrings(t.getNumberIndexType() ?? t)),
      ...knownStrings(checker, value),
    ]),
  ];
}
function isRawFact(checker: ts.TypeChecker, name: string | undefined, value: ts.Expression): boolean {
  return name === "kind" && knownStrings(checker, value).some((kind) => kind === "node" || kind === "edge");
}

function checkProperty(ctx: Context, node: ts.PropertyAssignment | ts.ShorthandPropertyAssignment): void {
  const name = propertyName(ctx.checker, node.name);
  const value = ts.isPropertyAssignment(node) ? node.initializer : node.name;
  if (isRawFact(ctx.checker, name, value)) ctx.report(node, "raw graph fact; submit an entity operation");
  if ((name === "requires" || name === "optional") && refersToGraph(ctx.checker, value))
    ctx.report(node, "manifest cannot request graph");
  checkSemanticProperty(ctx, node, name, value);
}

function checkSemanticProperty(ctx: Context, node: ts.Node, name: string | undefined, value: ts.Expression): void {
  if (name === "produces") checkProduces(ctx, node, value);
  if (name === "entityKind") checkEntityKind(ctx, node, value);
  if (name === "relationType") checkRelationType(ctx, node, value);
  if (name === "fields" && isEntityIntent(node.parent)) checkEntityFields(ctx, value);
}

function checkRelationType(ctx: Context, node: ts.Node, value: ts.Expression): void {
  const values = knownStrings(ctx.checker, value);
  if (values.length && !hasOwnerKinds(ctx.checker, ctx.root, value, new Set(), ctx.program)) {
    ctx.report(node, `relationType must use public entity metadata: ${values.join(", ")}`);
  }
}

function isEntityIntent(parent: ts.Node): boolean {
  if (!ts.isObjectLiteralExpression(parent)) return false;
  return parent.properties.some(
    (prop) =>
      ts.isPropertyAssignment(prop) &&
      prop.name.getText().replace(/^["']|["']$/g, "") === "intent" &&
      ts.isStringLiteralLike(prop.initializer) &&
      prop.initializer.text === "entity",
  );
}

function unwrapExpr(expr: ts.Expression): ts.Expression {
  let cur = expr;
  while (
    ts.isParenthesizedExpression(cur) ||
    ts.isAsExpression(cur) ||
    ts.isSatisfiesExpression(cur) ||
    ts.isTypeAssertionExpression(cur) ||
    ts.isNonNullExpression(cur)
  ) {
    cur = cur.expression;
  }
  return cur;
}

function checkEntityFields(ctx: Context, fieldsExpr: ts.Expression): void {
  const obj = unwrapExpr(fieldsExpr);
  if (!ts.isObjectLiteralExpression(obj)) return;
  for (const prop of obj.properties) {
    if (ts.isPropertyAssignment(prop)) checkEntityFieldProp(ctx, prop);
  }
}

function checkEntityFieldProp(ctx: Context, prop: ts.PropertyAssignment): void {
  const key = propertyName(ctx.checker, prop.name);
  if (key === "tags" && ts.isArrayLiteralExpression(unwrapExpr(prop.initializer))) {
    const literals = knownStrings(ctx.checker, prop.initializer);
    if (literals.length) ctx.report(prop, `entity fields.tags must not hardcode values: ${literals.join(", ")}`);
  }
  if (key === "status" && !hasOwnerKinds(ctx.checker, ctx.root, prop.initializer, new Set(), ctx.program)) {
    const literals = knownStrings(ctx.checker, prop.initializer);
    if (literals.length) ctx.report(prop, `entity fields.status must not hardcode values: ${literals.join(", ")}`);
  }
}

function checkAddRelationCall(ctx: Context, node: ts.CallExpression): void {
  if (!ts.isIdentifier(node.expression) || node.expression.text !== "addRelation") return;
  const arg = node.arguments[1];
  if (!arg || ts.isObjectLiteralExpression(unwrapExpr(arg))) return;
  checkRelationType(ctx, arg, arg);
}

function checkProduces(ctx: Context, node: ts.Node, value: ts.Expression): void {
  const kinds = producesValues(ctx.checker, value).filter((kind) => kind !== "*");
  checkKinds(ctx, node, kinds);
  if (
    (kinds.length || isProducer(ctx.checker, node.parent)) &&
    !hasOwnerKinds(ctx.checker, ctx.root, value, new Set(), ctx.program)
  )
    ctx.report(node, "produces must use public entity metadata");
}
function isProducer(checker: ts.TypeChecker, node: ts.Node): boolean {
  return ts.isObjectLiteralExpression(node) && !!checker.getTypeAtLocation(node).getProperty("run");
}

function checkEntityKind(ctx: Context, node: ts.Node, value: ts.Expression): void {
  const kinds = knownStrings(ctx.checker, value);
  checkKinds(ctx, node, kinds);
  if (kinds.length && !hasOwnerKinds(ctx.checker, ctx.root, value, new Set(), ctx.program))
    ctx.report(node, "entityKind must use public entity metadata");
}

function checkKinds(ctx: Context, node: ts.Node, kinds: readonly string[]): void {
  for (const kind of kinds) {
    if (!ctx.kinds.has(kind)) ctx.report(node, `unregistered entity kind: ${kind}`);
  }
}

function graphOrigin(checker: ts.TypeChecker, node: ts.Node): boolean {
  return (
    resolveSymbol(checker, node)?.declarations?.some((d) => isGraphDependency(d.getSourceFile().fileName)) ?? false
  );
}

function refersToGraph(checker: ts.TypeChecker, node: ts.Node, visited = new Set<ts.Node>()): boolean {
  if (visited.has(node)) return false;
  visited.add(node);
  if (isGraphName(checker, node)) return true;
  if (graphOrigin(checker, node)) return true;
  if (ts.isIdentifier(node) && bindingGraphToken(checker, node)) return true;
  return graphInSource(checker, node, visited);
}

function isGraphName(checker: ts.TypeChecker, node: ts.Node): boolean {
  return ts.isExpression(node)
    ? knownStrings(checker, node).includes("graph")
    : literalStrings(checker.getTypeAtLocation(node)).includes("graph");
}

function bindingGraphToken(checker: ts.TypeChecker, node: ts.Identifier): boolean {
  const decl = resolveSymbol(checker, node)?.valueDeclaration;
  if (!decl || !ts.isBindingElement(decl)) return false;
  const container = decl.parent.parent;
  return ts.isVariableDeclaration(container) && !!container.initializer && graphOrigin(checker, container.initializer);
}

function graphInSource(checker: ts.TypeChecker, node: ts.Node, visited: Set<ts.Node>): boolean {
  if (initializers(checker, node).some((init) => refersToGraph(checker, init, visited))) return true;
  return ts.forEachChild(node, (child) => refersToGraph(checker, child, visited) || undefined) ?? false;
}

function checkGraphUse(ctx: Context, node: ts.Node): void {
  if (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) checkProperty(ctx, node);
  if (ts.isCallExpression(node)) {
    checkAddRelationCall(ctx, node);
    if (node.arguments.some((arg) => refersToGraph(ctx.checker, arg))) ctx.report(node, "graph access; use operations");
  }
  if (isGraphMethod(ctx.checker, node)) ctx.report(node, "direct graph method access; use operations");
}

function isGraphMethod(checker: ts.TypeChecker, node: ts.Node): boolean {
  if (!ts.isBindingElement(node) && !ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node))
    return false;
  return checker
    .getTypeAtLocation(node)
    .getCallSignatures()
    .some((sig) => sig.declaration && isGraphDependency(sig.declaration.getSourceFile().fileName));
}

function scanFile(ctx: Context, sf: ts.SourceFile, fill: boolean): void {
  const visit = (node: ts.Node): void => {
    if (isIdDeclaration(node) || hasEntityIdShape(ctx.checker, node))
      ctx.report(node, "entity ID belongs to the owning entity plugin");
    if (fill) checkGraphUse(ctx, node);
    checkCopiedMetadata(ctx, node, fill);
    ts.forEachChild(node, visit);
  };
  visit(sf);
}

function checkCopiedMetadata(ctx: Context, node: ts.Node, fill: boolean): void {
  if (!ts.isStringLiteralLike(node)) return;
  const isNamespaced = /^[\w-]+(?:\.[\w-]+)+$/.test(node.text);
  if (isNamespaced && ctx.relations.has(node.text))
    ctx.report(node, `relation must use public entity metadata: ${node.text}`);
  if (!fill && ctx.kinds.has(node.text)) ctx.report(node, `kind must use public entity metadata: ${node.text}`);
}

const isNamespacedLiteral = (node: ts.Node): boolean =>
  ts.isStringLiteralLike(node) && /^[\w-]+(?:\.[\w-]+)+$/.test(node.text);

function needsTypeCheck(node: ts.Node): boolean {
  if (isIdDeclaration(node) || ts.isTemplateExpression(node) || isJoinCall(node)) return true;
  if (isNamespacedLiteral(node)) return true;
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) return true;
  return ts.forEachChild(node, (child) => needsTypeCheck(child) || undefined) ?? false;
}

function scanImports(root: string, file: string, opts: ts.CompilerOptions, out: Violation[]): boolean {
  const sf = parseTs(root, file);
  const visit = (node: ts.Node): void => {
    const bad = checkFillImport(root, file, opts, node);
    if (bad) add(out, "G2/fill-dependency", file, lineOf(sf, node.getStart(sf)), bad);
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return isFillPath(file) || needsTypeCheck(sf);
}

export function runFillBoundary(root: string, files: readonly string[]): Violation[] {
  const out: Violation[] = [];
  const opts = { ...loadTsOptions(root), allowJs: true, noEmit: true };
  const targets = files.filter(
    (file) => (isFillPath(file) || isCompositionPath(file)) && scanImports(root, file, opts, out),
  );
  if (targets.length === 0) return out;
  const program = ts.createProgram(
    files.filter((f) => /^(apps|packages|plugins)\//.test(f)).map((f) => path.resolve(root, f)),
    opts,
  );
  const checker = program.getTypeChecker();
  const kinds = collectKinds(program, root, checker);
  const relations = collectRelations(program, root);
  for (const file of targets) {
    const sf = program.getSourceFile(path.resolve(root, file));
    if (!sf) continue;
    const report = (node: ts.Node, message: string): void => {
      add(out, "G2/no-foreign-entity-hardcode", file, lineOf(sf, node.getStart(sf)), message);
    };
    scanFile({ checker, kinds, program, report, root, relations }, sf, isFillPath(file));
  }
  return out;
}
