import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { resolveSymbol } from "./fill-values.ts";
import { loadTsOptions, TS_EXTS, walkFiles, type Violation } from "./scan.ts";

const TARGET_ROOTS = ["packages", "plugins", "apps"];
const RULE_PARSE = "operation-schema/legacy-parse";
const RULE_EMPTY = "operation-schema/empty-schema";
const RULE_OPEN = "operation-schema/open-schema";
const RULE_ANY = "operation-schema/any-schema";
const MAP_KEYS = new Set(["properties", "patternProperties", "definitions", "$defs"]);
const ARRAY_SCHEMA_KEYS = new Set(["anyOf", "oneOf", "allOf"]);

interface PolicyContext {
  readonly root: string;
  readonly checker: ts.TypeChecker;
  readonly violations: Violation[];
  readonly seen: Set<string>;
  readonly visited: Set<string>;
  readonly mapSymbols: Set<ts.Symbol>;
}

function propName(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name)) return name.text;
  return undefined;
}

function isAnyAssertion(node: ts.Expression): boolean {
  if (ts.isParenthesizedExpression(node)) return isAnyAssertion(node.expression);
  if (!ts.isAsExpression(node) && !ts.isTypeAssertionExpression(node)) return false;
  return node.type.kind === ts.SyntaxKind.AnyKeyword || isAnyAssertion(node.expression);
}

function unwrapExpression(node: ts.Expression): ts.Expression {
  let current = node;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isTypeAssertionExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

function resolveValueSymbol(checker: ts.TypeChecker, node: ts.Node): ts.Symbol | undefined {
  const symbol = ts.isShorthandPropertyAssignment(node.parent)
    ? checker.getShorthandAssignmentValueSymbol(node.parent)
    : resolveSymbol(checker, node);
  return symbol && (symbol.flags & ts.SymbolFlags.Alias) !== 0 ? checker.getAliasedSymbol(symbol) : symbol;
}

function resolveVarInitializer(checker: ts.TypeChecker, node: ts.Node): ts.Expression | undefined {
  const decl = resolveValueSymbol(checker, node)?.valueDeclaration;
  return decl && ts.isVariableDeclaration(decl) ? decl.initializer : undefined;
}

function relFile(root: string, sf: ts.SourceFile): string {
  return path.relative(root, sf.fileName).split(path.sep).join("/");
}

function report(ctx: PolicyContext, sf: ts.SourceFile, rule: string, node: ts.Node, message: string): void {
  const file = relFile(ctx.root, sf);
  const lineNum = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
  const key = `${rule}\0${file}\0${String(lineNum)}\0${message}`;
  if (ctx.seen.has(key)) return;
  ctx.seen.add(key);
  ctx.violations.push({ rule, file, line: lineNum, message });
}

function markMapSpreads(ctx: PolicyContext, obj: ts.ObjectLiteralExpression, seen: Set<ts.Symbol>): void {
  for (const prop of obj.properties) {
    if (ts.isSpreadAssignment(prop)) markMapTarget(ctx, prop.expression, seen);
  }
}

function markMapSymbol(ctx: PolicyContext, symbol: ts.Symbol | undefined, seen: Set<ts.Symbol>): void {
  if (!symbol || seen.has(symbol)) return;
  seen.add(symbol);
  ctx.mapSymbols.add(symbol);
  const decl = symbol.valueDeclaration;
  if (decl && ts.isVariableDeclaration(decl) && decl.initializer) markMapTarget(ctx, decl.initializer, seen);
}

function markMapTarget(ctx: PolicyContext, expr: ts.Expression, seen = new Set<ts.Symbol>()): void {
  const val = unwrapExpression(expr);
  if (ts.isObjectLiteralExpression(val)) {
    markMapSpreads(ctx, val, seen);
    return;
  }
  if (ts.isIdentifier(val)) markMapSymbol(ctx, resolveValueSymbol(ctx.checker, val), seen);
}

function collectMapSymbols(ctx: PolicyContext, sf: ts.SourceFile): void {
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAssignment(node)) {
      const key = propName(node.name);
      if (key && MAP_KEYS.has(key)) markMapTarget(ctx, node.initializer);
    } else if (ts.isShorthandPropertyAssignment(node)) {
      const key = propName(node.name);
      if (key && MAP_KEYS.has(key)) markMapTarget(ctx, node.name);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
}

function inspectPropertyMapMember(ctx: PolicyContext, sf: ts.SourceFile, prop: ts.ObjectLiteralElementLike): void {
  if (ts.isPropertyAssignment(prop)) inspectSchemaExpression(ctx, sf, prop.initializer);
  else if (ts.isShorthandPropertyAssignment(prop)) inspectSchemaExpression(ctx, sf, prop.name);
  else if (ts.isSpreadAssignment(prop)) inspectPropertyMap(ctx, sf, prop.expression);
}

function inspectPropertyMap(ctx: PolicyContext, sf: ts.SourceFile, expr: ts.Expression): void {
  const val = unwrapExpression(expr);
  if (ts.isIdentifier(val)) {
    const visitKey = `map\0${sf.fileName}\0${String(val.getStart(sf))}\0${val.text}`;
    if (ctx.visited.has(visitKey)) return;
    ctx.visited.add(visitKey);
    const init = resolveVarInitializer(ctx.checker, val);
    if (init) inspectPropertyMap(ctx, init.getSourceFile(), init);
    return;
  }
  if (!ts.isObjectLiteralExpression(val)) return;
  for (const prop of val.properties) inspectPropertyMapMember(ctx, sf, prop);
}

function inspectElements(ctx: PolicyContext, sf: ts.SourceFile, expr: ts.Expression): void {
  const val = unwrapExpression(expr);
  if (ts.isIdentifier(val)) {
    const visitKey = `arr\0${sf.fileName}\0${String(val.getStart(sf))}\0${val.text}`;
    if (ctx.visited.has(visitKey)) return;
    ctx.visited.add(visitKey);
    const init = resolveVarInitializer(ctx.checker, val);
    if (init) inspectElements(ctx, init.getSourceFile(), init);
    return;
  }
  if (!ts.isArrayLiteralExpression(val)) return;
  for (const el of val.elements) {
    if (ts.isSpreadElement(el)) inspectElements(ctx, sf, el.expression);
    else inspectSchemaExpression(ctx, sf, el);
  }
}

function inspectChildSchemas(
  ctx: PolicyContext,
  sf: ts.SourceFile,
  key: string,
  init: ts.Expression,
  val: ts.Expression,
): void {
  if (MAP_KEYS.has(key)) {
    inspectPropertyMap(ctx, sf, init);
    return;
  }
  if (key === "items") {
    if (ts.isArrayLiteralExpression(val)) inspectElements(ctx, sf, val);
    else inspectSchemaExpression(ctx, sf, init);
    return;
  }
  if (ARRAY_SCHEMA_KEYS.has(key)) inspectElements(ctx, sf, init);
}

function inspectSchemaPropertyValue(
  ctx: PolicyContext,
  sf: ts.SourceFile,
  key: string | undefined,
  prop: ts.PropertyAssignment,
): void {
  if (isAnyAssertion(prop.initializer)) {
    report(ctx, sf, RULE_ANY, prop.initializer, "any type assertion is forbidden in operation inputSchema");
  }
  const val = unwrapExpression(prop.initializer);
  if (key === "additionalProperties" && val.kind === ts.SyntaxKind.TrueKeyword) {
    report(ctx, sf, RULE_OPEN, prop, "additionalProperties: true is forbidden in operation inputSchema");
  }
  if (key === "type" && ts.isStringLiteral(val) && val.text === "any") {
    report(ctx, sf, RULE_ANY, prop, 'type: "any" is forbidden in operation inputSchema');
  }
  if (key) inspectChildSchemas(ctx, sf, key, prop.initializer, val);
}

function inspectSchemaMemberValue(
  ctx: PolicyContext,
  sf: ts.SourceFile,
  key: string | undefined,
  prop: ts.MethodDeclaration | ts.PropertyAssignment | ts.ShorthandPropertyAssignment,
): void {
  if (ts.isPropertyAssignment(prop)) {
    inspectSchemaPropertyValue(ctx, sf, key, prop);
    return;
  }
  if (ts.isShorthandPropertyAssignment(prop) && key) {
    if (MAP_KEYS.has(key)) inspectPropertyMap(ctx, sf, prop.name);
    else if (ARRAY_SCHEMA_KEYS.has(key)) inspectElements(ctx, sf, prop.name);
  }
}

function inspectSchemaMember(ctx: PolicyContext, sf: ts.SourceFile, prop: ts.ObjectLiteralElementLike): void {
  if (!ts.isMethodDeclaration(prop) && !ts.isPropertyAssignment(prop) && !ts.isShorthandPropertyAssignment(prop)) {
    return;
  }
  const key = propName(prop.name);
  if (key === "parse") {
    report(ctx, sf, RULE_PARSE, prop, "Legacy { parse } validator is forbidden in operation inputSchema");
  }
  inspectSchemaMemberValue(ctx, sf, key, prop);
}

function inspectSchemaObject(ctx: PolicyContext, sf: ts.SourceFile, obj: ts.ObjectLiteralExpression): void {
  if (obj.properties.length === 0) {
    report(ctx, sf, RULE_EMPTY, obj, "Empty object literal {} is forbidden in operation inputSchema");
    return;
  }
  for (const prop of obj.properties) inspectSchemaMember(ctx, sf, prop);
}

function inspectSchemaExpression(ctx: PolicyContext, sf: ts.SourceFile, expr: ts.Expression): void {
  if (isAnyAssertion(expr)) {
    report(ctx, sf, RULE_ANY, expr, "any type assertion is forbidden in operation inputSchema");
  }
  const val = unwrapExpression(expr);
  if (ts.isObjectLiteralExpression(val)) {
    inspectSchemaObject(ctx, sf, val);
    return;
  }
  if (!ts.isIdentifier(val)) return;
  const visitKey = `schema\0${sf.fileName}\0${String(val.getStart(sf))}\0${val.text}`;
  if (ctx.visited.has(visitKey)) return;
  ctx.visited.add(visitKey);
  const init = resolveVarInitializer(ctx.checker, val);
  if (init) inspectSchemaExpression(ctx, init.getSourceFile(), init);
}

function checkSchemaDecl(ctx: PolicyContext, sf: ts.SourceFile, decl: ts.VariableDeclaration): void {
  if (!decl.initializer) return;
  const symbol = ctx.checker.getSymbolAtLocation(decl.name);
  if (symbol && ctx.mapSymbols.has(symbol)) return;
  const val = unwrapExpression(decl.initializer);
  if (ts.isObjectLiteralExpression(val)) inspectSchemaExpression(ctx, sf, decl.initializer);
  else if (ts.isArrayLiteralExpression(val)) inspectElements(ctx, sf, val);
}

function checkSchemaFileTopLevel(ctx: PolicyContext, sf: ts.SourceFile): void {
  for (const stmt of sf.statements) {
    if (!ts.isVariableStatement(stmt)) continue;
    for (const decl of stmt.declarationList.declarations) checkSchemaDecl(ctx, sf, decl);
  }
}

function checkInputSchemaSignature(ctx: PolicyContext, sf: ts.SourceFile, node: ts.PropertySignature): void {
  if (node.type?.kind === ts.SyntaxKind.AnyKeyword) {
    report(ctx, sf, RULE_ANY, node.type, "any type annotation is forbidden");
  }
}

function checkInputSchemaProperty(ctx: PolicyContext, sf: ts.SourceFile, node: ts.Node): boolean {
  if (!ts.isPropertyAssignment(node) && !ts.isShorthandPropertyAssignment(node) && !ts.isPropertySignature(node)) {
    return false;
  }
  if (propName(node.name) !== "inputSchema") return false;
  if (ts.isPropertySignature(node)) checkInputSchemaSignature(ctx, sf, node);
  else inspectSchemaExpression(ctx, sf, ts.isPropertyAssignment(node) ? node.initializer : node.name);
  return true;
}

function checkFile(ctx: PolicyContext, sf: ts.SourceFile): void {
  if (sf.fileName.endsWith(".operation-schemas.ts")) checkSchemaFileTopLevel(ctx, sf);
  const visit = (node: ts.Node): void => {
    if (checkInputSchemaProperty(ctx, sf, node)) return;
    ts.forEachChild(node, visit);
  };
  visit(sf);
}

export function checkOperationSchemaPolicy(root: string): Violation[] {
  const realRoot = fs.realpathSync(root);
  const files = walkFiles(realRoot, TS_EXTS).filter(
    (file) => TARGET_ROOTS.some((dir) => file.startsWith(`${dir}/`)) && !file.endsWith(".d.ts"),
  );
  const compiler = { ...loadTsOptions(realRoot), allowJs: true, noEmit: true, noLib: true };
  const program = ts.createProgram(
    files.map((file) => path.resolve(realRoot, file)),
    compiler,
  );
  const ctx: PolicyContext = {
    root: realRoot,
    checker: program.getTypeChecker(),
    violations: [],
    seen: new Set(),
    visited: new Set(),
    mapSymbols: new Set(),
  };
  const sources = files
    .map((file) => program.getSourceFile(path.resolve(realRoot, file)))
    .filter((sf) => sf !== undefined);
  for (const sf of sources) collectMapSymbols(ctx, sf);
  for (const sf of sources) checkFile(ctx, sf);
  return ctx.violations;
}
