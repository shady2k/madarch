import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { TS_EXTS, walkFiles, type Violation } from "./scan.ts";

const TARGET_ROOTS = ["packages", "plugins", "apps"];
const RULE_PARSE = "operation-schema/legacy-parse";
const RULE_EMPTY = "operation-schema/empty-schema";
const RULE_OPEN = "operation-schema/open-schema";
const RULE_ANY = "operation-schema/any-schema";
const MAP_KEYS = new Set(["properties", "patternProperties", "definitions", "$defs"]);
const ARRAY_SCHEMA_KEYS = new Set(["anyOf", "oneOf", "allOf"]);

interface FileEntry {
  readonly file: string;
  readonly sf: ts.SourceFile;
}

interface PolicyContext {
  readonly root: string;
  readonly files: Map<string, FileEntry>;
  readonly violations: Violation[];
  readonly seen: Set<string>;
  readonly visited: Set<string>;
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

function loadFile(ctx: PolicyContext, file: string): FileEntry | undefined {
  const normalized = file.split(path.sep).join("/");
  const cached = ctx.files.get(normalized);
  if (cached) return cached;
  const full = path.join(ctx.root, normalized);
  if (!fs.existsSync(full) || !fs.statSync(full).isFile()) return undefined;
  const text = fs.readFileSync(full, "utf8");
  const kind = normalized.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const entry = { file: normalized, sf: ts.createSourceFile(normalized, text, ts.ScriptTarget.Latest, true, kind) };
  ctx.files.set(normalized, entry);
  return entry;
}

function report(ctx: PolicyContext, entry: FileEntry, rule: string, node: ts.Node, message: string): void {
  const { line } = entry.sf.getLineAndCharacterOfPosition(node.getStart(entry.sf));
  const lineNum = line + 1;
  const key = `${rule}\0${entry.file}\0${String(lineNum)}\0${message}`;
  if (ctx.seen.has(key)) return;
  ctx.seen.add(key);
  ctx.violations.push({ rule, file: entry.file, line: lineNum, message });
}

function findVarInitializer(statements: ts.NodeArray<ts.Statement>, name: string): ts.Expression | undefined {
  for (const stmt of statements) {
    if (!ts.isVariableStatement(stmt)) continue;
    for (const decl of stmt.declarationList.declarations) {
      if (ts.isIdentifier(decl.name) && decl.name.text === name && decl.initializer) return decl.initializer;
    }
  }
  return undefined;
}

function resolveRelativeFile(ctx: PolicyContext, fromFile: string, specifier: string): FileEntry | undefined {
  if (!specifier.startsWith(".")) return undefined;
  const base = path.resolve(ctx.root, path.dirname(fromFile), specifier);
  const rootResolved = path.resolve(ctx.root);
  const candidates = [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts")];
  for (const candidate of candidates) {
    if (!candidate.startsWith(`${rootResolved}${path.sep}`)) continue;
    const loaded = loadFile(ctx, path.relative(rootResolved, candidate));
    if (loaded) return loaded;
  }
  return undefined;
}

function namedImportsOf(stmt: ts.Statement): ts.NamedImports | undefined {
  if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) return undefined;
  const bindings = stmt.importClause?.namedBindings;
  return bindings && ts.isNamedImports(bindings) ? bindings : undefined;
}

function findNamedImport(stmt: ts.Statement, localName: string): { specifier: string; exported: string } | undefined {
  const bindings = namedImportsOf(stmt);
  const match = bindings?.elements.find((el) => el.name.text === localName);
  if (!match || !ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) return undefined;
  return { specifier: stmt.moduleSpecifier.text, exported: match.propertyName?.text ?? match.name.text };
}

function resolveLocal(ident: ts.Identifier): ts.Expression | undefined {
  let current: ts.Node = ident.parent;
  while (!ts.isSourceFile(current)) {
    if (ts.isBlock(current)) {
      const init = findVarInitializer(current.statements, ident.text);
      if (init) return init;
    }
    current = current.parent;
  }
  return findVarInitializer(current.statements, ident.text);
}

function resolveIdentifier(
  ctx: PolicyContext,
  entry: FileEntry,
  ident: ts.Identifier,
): { entry: FileEntry; init: ts.Expression } | undefined {
  const local = resolveLocal(ident);
  if (local) return { entry, init: local };
  for (const stmt of entry.sf.statements) {
    const imp = findNamedImport(stmt, ident.text);
    if (!imp) continue;
    const target = resolveRelativeFile(ctx, entry.file, imp.specifier);
    const init = target && findVarInitializer(target.sf.statements, imp.exported);
    if (target && init) return { entry: target, init };
  }
  return undefined;
}

function inspectPropertyMap(ctx: PolicyContext, entry: FileEntry, expr: ts.Expression): void {
  const val = unwrapExpression(expr);
  if (ts.isIdentifier(val)) {
    const visitKey = `map\0${entry.file}\0${String(val.getStart(entry.sf))}\0${val.text}`;
    if (ctx.visited.has(visitKey)) return;
    ctx.visited.add(visitKey);
    const resolved = resolveIdentifier(ctx, entry, val);
    if (resolved) inspectPropertyMap(ctx, resolved.entry, resolved.init);
    return;
  }
  if (!ts.isObjectLiteralExpression(val)) return;
  for (const prop of val.properties) {
    if (ts.isPropertyAssignment(prop)) inspectSchemaExpression(ctx, entry, prop.initializer);
  }
}

function inspectElements(ctx: PolicyContext, entry: FileEntry, arr: ts.ArrayLiteralExpression): void {
  for (const el of arr.elements) inspectSchemaExpression(ctx, entry, el);
}

function inspectChildSchemas(
  ctx: PolicyContext,
  entry: FileEntry,
  key: string,
  init: ts.Expression,
  val: ts.Expression,
): void {
  if (MAP_KEYS.has(key)) {
    inspectPropertyMap(ctx, entry, init);
    return;
  }
  if (key === "items") {
    if (ts.isArrayLiteralExpression(val)) inspectElements(ctx, entry, val);
    else inspectSchemaExpression(ctx, entry, init);
    return;
  }
  if (ARRAY_SCHEMA_KEYS.has(key) && ts.isArrayLiteralExpression(val)) inspectElements(ctx, entry, val);
}

function inspectSchemaPropertyValue(
  ctx: PolicyContext,
  entry: FileEntry,
  key: string | undefined,
  prop: ts.PropertyAssignment,
): void {
  if (isAnyAssertion(prop.initializer)) {
    report(ctx, entry, RULE_ANY, prop.initializer, "any type assertion is forbidden in operation inputSchema");
  }
  const val = unwrapExpression(prop.initializer);
  if (key === "additionalProperties" && val.kind === ts.SyntaxKind.TrueKeyword) {
    report(ctx, entry, RULE_OPEN, prop, "additionalProperties: true is forbidden in operation inputSchema");
  }
  if (key === "type" && ts.isStringLiteral(val) && val.text === "any") {
    report(ctx, entry, RULE_ANY, prop, 'type: "any" is forbidden in operation inputSchema');
  }
  if (key) inspectChildSchemas(ctx, entry, key, prop.initializer, val);
}

function inspectSchemaObject(ctx: PolicyContext, entry: FileEntry, obj: ts.ObjectLiteralExpression): void {
  if (obj.properties.length === 0) {
    report(ctx, entry, RULE_EMPTY, obj, "Empty object literal {} is forbidden in operation inputSchema");
    return;
  }
  for (const prop of obj.properties) {
    if (!ts.isMethodDeclaration(prop) && !ts.isPropertyAssignment(prop) && !ts.isShorthandPropertyAssignment(prop))
      continue;
    const key = propName(prop.name);
    if (key === "parse") {
      report(ctx, entry, RULE_PARSE, prop, "Legacy { parse } validator is forbidden in operation inputSchema");
    }
    if (ts.isPropertyAssignment(prop)) inspectSchemaPropertyValue(ctx, entry, key, prop);
  }
}

function inspectSchemaExpression(ctx: PolicyContext, entry: FileEntry, expr: ts.Expression): void {
  if (isAnyAssertion(expr)) {
    report(ctx, entry, RULE_ANY, expr, "any type assertion is forbidden in operation inputSchema");
  }
  const val = unwrapExpression(expr);
  if (ts.isObjectLiteralExpression(val)) {
    inspectSchemaObject(ctx, entry, val);
    return;
  }
  if (!ts.isIdentifier(val)) return;
  const visitKey = `schema\0${entry.file}\0${String(val.getStart(entry.sf))}\0${val.text}`;
  if (ctx.visited.has(visitKey)) return;
  ctx.visited.add(visitKey);
  const resolved = resolveIdentifier(ctx, entry, val);
  if (resolved) inspectSchemaExpression(ctx, resolved.entry, resolved.init);
}

function checkSchemaDecl(ctx: PolicyContext, entry: FileEntry, decl: ts.VariableDeclaration): void {
  if (!decl.initializer) return;
  const val = unwrapExpression(decl.initializer);
  if (ts.isObjectLiteralExpression(val)) inspectSchemaExpression(ctx, entry, decl.initializer);
  else if (ts.isArrayLiteralExpression(val)) inspectElements(ctx, entry, val);
}

function checkSchemaFileTopLevel(ctx: PolicyContext, entry: FileEntry): void {
  for (const stmt of entry.sf.statements) {
    if (!ts.isVariableStatement(stmt)) continue;
    for (const decl of stmt.declarationList.declarations) checkSchemaDecl(ctx, entry, decl);
  }
}

function checkFile(ctx: PolicyContext, file: string): void {
  const entry = loadFile(ctx, file);
  if (!entry) return;
  if (entry.file.endsWith(".operation-schemas.ts")) checkSchemaFileTopLevel(ctx, entry);
  const visit = (node: ts.Node) => {
    if (ts.isPropertyAssignment(node) && propName(node.name) === "inputSchema") {
      inspectSchemaExpression(ctx, entry, node.initializer);
      return;
    }
    if (ts.isPropertySignature(node) && propName(node.name) === "inputSchema") {
      if (node.type?.kind === ts.SyntaxKind.AnyKeyword) {
        report(ctx, entry, RULE_ANY, node.type, "any type annotation is forbidden");
      }
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(entry.sf);
}

export function checkOperationSchemaPolicy(root: string): Violation[] {
  const ctx: PolicyContext = { root, files: new Map(), violations: [], seen: new Set(), visited: new Set() };
  const files = walkFiles(root, TS_EXTS).filter(
    (file) => TARGET_ROOTS.some((dir) => file.startsWith(`${dir}/`)) && !file.endsWith(".d.ts"),
  );
  for (const file of files) checkFile(ctx, file);
  return ctx.violations;
}
