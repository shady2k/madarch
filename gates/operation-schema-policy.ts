import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { propertyName, resolveSymbol } from "./fill-values.ts";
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
  readonly tableSymbols: Set<ts.Symbol>;
}

interface EffectiveMember {
  readonly sf: ts.SourceFile;
  readonly prop: ts.ObjectLiteralElementLike;
  readonly expr: ts.Expression | undefined;
}

function isAnyAssertion(node: ts.Expression): boolean {
  if (ts.isParenthesizedExpression(node)) return isAnyAssertion(node.expression);
  if (!ts.isAsExpression(node) && !ts.isTypeAssertionExpression(node)) return false;
  return node.type.kind === ts.SyntaxKind.AnyKeyword || isAnyAssertion(node.expression);
}

function isAnyType(type: ts.Type): boolean {
  if ((type.flags & ts.TypeFlags.Any) === 0) return false;
  return (type as { intrinsicName?: string }).intrinsicName !== "error";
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

function resolveStaticExpression(
  checker: ts.TypeChecker,
  expr: ts.Expression,
  seen = new Set<ts.Node>(),
): ts.Expression {
  const val = unwrapExpression(expr);
  if (!ts.isIdentifier(val) || seen.has(val)) return val;
  seen.add(val);
  const init = resolveVarInitializer(checker, val);
  return init ? resolveStaticExpression(checker, init, seen) : val;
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

function once(ctx: PolicyContext, prefix: string, sf: ts.SourceFile, node: ts.Node): boolean {
  const key = `${prefix}\0${sf.fileName}\0${String(node.getStart(sf))}`;
  if (ctx.visited.has(key)) return false;
  ctx.visited.add(key);
  return true;
}

function isObjectValuesCall(node: ts.Expression): ts.Expression | undefined {
  const val = unwrapExpression(node);
  if (!ts.isCallExpression(val) || val.arguments.length !== 1) return undefined;
  const callee = val.expression;
  if (
    ts.isPropertyAccessExpression(callee) &&
    ts.isIdentifier(callee.expression) &&
    callee.expression.text === "Object" &&
    callee.name.text === "values"
  ) {
    return val.arguments[0];
  }
  return undefined;
}

function isClosedHelperCall(ctx: PolicyContext, node: ts.Expression): ts.Expression | undefined {
  const val = unwrapExpression(node);
  if (!ts.isCallExpression(val) || val.arguments.length < 1) return undefined;
  const callee = val.expression;
  if (!ts.isIdentifier(callee)) return undefined;
  const symbol = resolveValueSymbol(ctx.checker, callee);
  const name = symbol?.getName() ?? callee.text;
  if (name === "closed") return val.arguments[0];
  return undefined;
}

function isObjectSchemaType(ctx: PolicyContext, entry: EffectiveMember | undefined): boolean {
  if (!entry?.expr) return false;
  const val = resolveStaticExpression(ctx.checker, entry.expr);
  if (ts.isStringLiteralLike(val)) return val.text === "object";
  if (!ts.isArrayLiteralExpression(val) || val.elements.length !== 2) return false;
  const parts = val.elements.map((el) => resolveStaticExpression(ctx.checker, el));
  const texts = parts.map((p) => (ts.isStringLiteralLike(p) ? p.text : undefined));
  return texts.includes("null") && texts.includes("object");
}

function resolveBoolean(ctx: PolicyContext, entry: EffectiveMember | undefined): boolean | undefined {
  if (!entry?.expr) return undefined;
  const val = resolveStaticExpression(ctx.checker, entry.expr);
  if (val.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (val.kind === ts.SyntaxKind.TrueKeyword) return true;
  return undefined;
}

function memberExpr(prop: ts.ObjectLiteralElementLike): ts.Expression | undefined {
  if (ts.isPropertyAssignment(prop)) return prop.initializer;
  if (ts.isShorthandPropertyAssignment(prop)) return prop.name;
  return undefined;
}

function recordEffectiveMember(
  ctx: PolicyContext,
  sf: ts.SourceFile,
  prop: ts.ObjectLiteralElementLike,
  out: Map<string, EffectiveMember>,
  seen: Set<ts.Node>,
): void {
  if (ts.isSpreadAssignment(prop)) {
    const target = resolveStaticExpression(ctx.checker, prop.expression);
    if (ts.isObjectLiteralExpression(target)) collectEffectiveMembers(ctx, target.getSourceFile(), target, out, seen);
    return;
  }
  if (!ts.isMethodDeclaration(prop) && !ts.isPropertyAssignment(prop) && !ts.isShorthandPropertyAssignment(prop)) {
    return;
  }
  const key = propertyName(ctx.checker, prop.name);
  if (key) out.set(key, { sf, prop, expr: memberExpr(prop) });
}

function collectEffectiveMembers(
  ctx: PolicyContext,
  sf: ts.SourceFile,
  obj: ts.ObjectLiteralExpression,
  out: Map<string, EffectiveMember>,
  seen: Set<ts.Node>,
): void {
  if (seen.has(obj)) return;
  seen.add(obj);
  for (const prop of obj.properties) recordEffectiveMember(ctx, sf, prop, out, seen);
}

function inspectPropertyMapMember(ctx: PolicyContext, sf: ts.SourceFile, prop: ts.ObjectLiteralElementLike): void {
  if (ts.isPropertyAssignment(prop)) inspectSchemaExpression(ctx, sf, prop.initializer);
  else if (ts.isShorthandPropertyAssignment(prop)) inspectSchemaExpression(ctx, sf, prop.name);
  else if (ts.isSpreadAssignment(prop)) inspectPropertyMap(ctx, sf, prop.expression);
}

function inspectPropertyMap(ctx: PolicyContext, sf: ts.SourceFile, expr: ts.Expression): void {
  const val = unwrapExpression(expr);
  if (ts.isIdentifier(val)) {
    if (!once(ctx, "map", sf, val)) return;
    const init = resolveVarInitializer(ctx.checker, val);
    if (init) inspectPropertyMap(ctx, init.getSourceFile(), init);
    return;
  }
  if (!ts.isObjectLiteralExpression(val)) return;
  for (const prop of val.properties) inspectPropertyMapMember(ctx, sf, prop);
}

function inspectSchemaTableMember(ctx: PolicyContext, sf: ts.SourceFile, prop: ts.ObjectLiteralElementLike): void {
  if (ts.isPropertyAssignment(prop)) inspectSchemaExpression(ctx, sf, prop.initializer);
  else if (ts.isShorthandPropertyAssignment(prop)) inspectSchemaExpression(ctx, sf, prop.name);
  else if (ts.isSpreadAssignment(prop)) inspectSchemaTable(ctx, sf, prop.expression);
}

function inspectSchemaTable(ctx: PolicyContext, sf: ts.SourceFile, expr: ts.Expression): void {
  const val = unwrapExpression(expr);
  if (ts.isIdentifier(val)) {
    const symbol = resolveValueSymbol(ctx.checker, val);
    if (symbol) ctx.tableSymbols.add(symbol);
    if (!once(ctx, "table", sf, val)) return;
    const init = resolveVarInitializer(ctx.checker, val);
    if (init) inspectSchemaTable(ctx, init.getSourceFile(), init);
    return;
  }
  if (!ts.isObjectLiteralExpression(val)) return;
  for (const prop of val.properties) inspectSchemaTableMember(ctx, sf, prop);
}

function inspectElements(ctx: PolicyContext, sf: ts.SourceFile, expr: ts.Expression): void {
  const valuesArg = isObjectValuesCall(expr);
  if (valuesArg) {
    inspectSchemaTable(ctx, sf, valuesArg);
    return;
  }
  const val = unwrapExpression(expr);
  if (ts.isIdentifier(val)) {
    if (!once(ctx, "arr", sf, val)) return;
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

function inspectChildSchemas(ctx: PolicyContext, sf: ts.SourceFile, key: string, expr: ts.Expression): void {
  const val = unwrapExpression(expr);
  if (MAP_KEYS.has(key)) {
    inspectPropertyMap(ctx, sf, expr);
    return;
  }
  if (key === "items") {
    if (ts.isArrayLiteralExpression(val)) inspectElements(ctx, sf, val);
    else inspectSchemaExpression(ctx, sf, expr);
    return;
  }
  if (ARRAY_SCHEMA_KEYS.has(key)) inspectElements(ctx, sf, expr);
}

function checkClosedness(
  ctx: PolicyContext,
  sf: ts.SourceFile,
  obj: ts.ObjectLiteralExpression,
  effective: Map<string, EffectiveMember>,
): void {
  const addProp = effective.get("additionalProperties");
  const addBool = resolveBoolean(ctx, addProp);
  if (isObjectSchemaType(ctx, effective.get("type"))) {
    if (addBool !== false) {
      const target = addProp ?? { sf, prop: obj };
      const message =
        addBool === true
          ? "additionalProperties: true is forbidden in operation inputSchema"
          : "Object schema must set additionalProperties: false";
      report(ctx, target.sf, RULE_OPEN, target.prop, message);
    }
    return;
  }
  if (addBool === true && addProp) {
    report(
      ctx,
      addProp.sf,
      RULE_OPEN,
      addProp.prop,
      "additionalProperties: true is forbidden in operation inputSchema",
    );
  }
}

function inspectEffectiveEntry(ctx: PolicyContext, key: string, entry: EffectiveMember): void {
  if (key === "parse") {
    report(ctx, entry.sf, RULE_PARSE, entry.prop, "Legacy { parse } validator is forbidden in operation inputSchema");
  }
  if (!entry.expr) return;
  if (isAnyAssertion(entry.expr)) {
    report(ctx, entry.sf, RULE_ANY, entry.expr, "any type assertion is forbidden in operation inputSchema");
  }
  const resolved = resolveStaticExpression(ctx.checker, entry.expr);
  if (key === "type" && ts.isStringLiteralLike(resolved) && resolved.text === "any") {
    report(ctx, entry.sf, RULE_ANY, entry.prop, 'type: "any" is forbidden in operation inputSchema');
  }
  inspectChildSchemas(ctx, entry.sf, key, entry.expr);
}

function inspectSchemaObject(ctx: PolicyContext, sf: ts.SourceFile, obj: ts.ObjectLiteralExpression): void {
  if (obj.properties.length === 0) {
    report(ctx, sf, RULE_EMPTY, obj, "Empty object literal {} is forbidden in operation inputSchema");
    return;
  }
  const effective = new Map<string, EffectiveMember>();
  collectEffectiveMembers(ctx, sf, obj, effective, new Set());
  for (const [key, entry] of effective) inspectEffectiveEntry(ctx, key, entry);
  checkClosedness(ctx, sf, obj, effective);
}

function checkAnyAtPosition(ctx: PolicyContext, sf: ts.SourceFile, expr: ts.Expression): void {
  if (isAnyAssertion(expr)) {
    report(ctx, sf, RULE_ANY, expr, "any type assertion is forbidden in operation inputSchema");
    return;
  }
  if (isAnyType(ctx.checker.getTypeAtLocation(expr))) {
    report(ctx, sf, RULE_ANY, expr, "any type is forbidden in operation inputSchema");
  }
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
  if (ts.isElementAccessExpression(val)) {
    inspectSchemaTable(ctx, sf, val.expression);
    return;
  }
  const closedArg = isClosedHelperCall(ctx, val);
  if (closedArg) {
    inspectPropertyMap(ctx, sf, closedArg);
    return;
  }
  if (!ts.isIdentifier(val)) return;
  if (!once(ctx, "schema", sf, val)) return;
  const init = resolveVarInitializer(ctx.checker, val);
  if (init) inspectSchemaExpression(ctx, init.getSourceFile(), init);
}

function isExported(stmt: ts.VariableStatement): boolean {
  return stmt.modifiers?.some((mod) => mod.kind === ts.SyntaxKind.ExportKeyword) ?? false;
}

function exportedDeclarations(sf: ts.SourceFile): ts.VariableDeclaration[] {
  const out: ts.VariableDeclaration[] = [];
  for (const stmt of sf.statements) {
    if (ts.isVariableStatement(stmt) && isExported(stmt)) out.push(...stmt.declarationList.declarations);
  }
  return out;
}

function markSchemaTableDecl(ctx: PolicyContext, decl: ts.VariableDeclaration): void {
  const valuesArg = decl.initializer ? isObjectValuesCall(decl.initializer) : undefined;
  const target = valuesArg ? unwrapExpression(valuesArg) : undefined;
  if (!target || !ts.isIdentifier(target)) return;
  const symbol = resolveValueSymbol(ctx.checker, target);
  if (symbol) ctx.tableSymbols.add(symbol);
}

function markSchemaTablesInFile(ctx: PolicyContext, sf: ts.SourceFile): void {
  for (const decl of exportedDeclarations(sf)) markSchemaTableDecl(ctx, decl);
}

function checkExportedSchemaDecl(ctx: PolicyContext, sf: ts.SourceFile, decl: ts.VariableDeclaration): void {
  if (!decl.initializer) return;
  const name = ts.isIdentifier(decl.name) ? decl.name.text : undefined;
  if (name === "operationSchemas") {
    inspectElements(ctx, sf, decl.initializer);
    return;
  }
  const symbol = ctx.checker.getSymbolAtLocation(decl.name);
  if (symbol && ctx.tableSymbols.has(symbol)) {
    inspectSchemaTable(ctx, sf, decl.initializer);
    return;
  }
  const val = unwrapExpression(decl.initializer);
  if (ts.isObjectLiteralExpression(val) || isClosedHelperCall(ctx, val)) {
    inspectSchemaExpression(ctx, sf, decl.initializer);
  }
}

function checkSchemaFileExports(ctx: PolicyContext, sf: ts.SourceFile): void {
  for (const decl of exportedDeclarations(sf)) checkExportedSchemaDecl(ctx, sf, decl);
}

function checkInputSchemaSignature(ctx: PolicyContext, sf: ts.SourceFile, node: ts.PropertySignature): void {
  if (node.type && isAnyType(ctx.checker.getTypeFromTypeNode(node.type))) {
    report(ctx, sf, RULE_ANY, node.type, "any type annotation is forbidden");
  }
}

function checkInputSchemaProperty(ctx: PolicyContext, sf: ts.SourceFile, node: ts.Node): boolean {
  if (!ts.isPropertyAssignment(node) && !ts.isShorthandPropertyAssignment(node) && !ts.isPropertySignature(node)) {
    return false;
  }
  if (propertyName(ctx.checker, node.name) !== "inputSchema") return false;
  if (ts.isPropertySignature(node)) {
    checkInputSchemaSignature(ctx, sf, node);
    return true;
  }
  const expr = ts.isPropertyAssignment(node) ? node.initializer : node.name;
  checkAnyAtPosition(ctx, sf, expr);
  inspectSchemaExpression(ctx, sf, expr);
  return true;
}

function checkFile(ctx: PolicyContext, sf: ts.SourceFile): void {
  if (sf.fileName.endsWith(".operation-schemas.ts")) checkSchemaFileExports(ctx, sf);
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
    tableSymbols: new Set(),
  };
  const sources = files
    .map((file) => program.getSourceFile(path.resolve(realRoot, file)))
    .filter((sf) => sf !== undefined);
  for (const sf of sources) {
    if (sf.fileName.endsWith(".operation-schemas.ts")) markSchemaTablesInFile(ctx, sf);
  }
  for (const sf of sources) checkFile(ctx, sf);
  return ctx.violations;
}
