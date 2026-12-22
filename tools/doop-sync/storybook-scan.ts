import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { assertNoControlChars, assertSafeJsonObject, assertSafeRelativePath, isPathWithinDir } from "./security.ts";

export type PluginScanMeta = {
  packageName: string | null;
  slot: string | null;
  componentIds: string[];
  storyFiles: string[];
};

const CONTRACT_UI_SPEC = "@madarch/contract-ui";
const STORY_FILE_RE = /\.stories\.(?:ts|tsx|mdx)$/i;
const META_VALUE_RE = /^[a-zA-Z0-9._-]+$/;
const SKIP_DIRS = new Set(["node_modules", "dist"]);
const MAX_SCAN_DEPTH = 4;
const MAX_META_BYTES = 64 * 1024;
const emptyMeta = (): PluginScanMeta => ({ packageName: null, slot: null, componentIds: [], storyFiles: [] });

type UiPluginBindings = { names: Set<string>; namespaces: Set<string> };
type ExtractedMeta = { slots: Set<string>; componentIds: Set<string> };

function readBoundedFileIfSafe(baseDir: string, filePath: string, label: string): string | null {
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(filePath);
  } catch {
    return null;
  }
  if (stat.isSymbolicLink() || !isPathWithinDir(baseDir, filePath)) {
    throw new Error(`Symlink rejected in plugin directory: "${label}"`);
  }
  if (!stat.isFile()) return null;
  if (stat.size > MAX_META_BYTES) {
    throw new Error(`Plugin metadata file exceeds ${String(MAX_META_BYTES)} bytes: "${label}"`);
  }
  return fs.readFileSync(filePath, "utf8");
}

function readPackageName(pluginDir: string, plugin: string): string | null {
  const raw = readBoundedFileIfSafe(pluginDir, path.join(pluginDir, "package.json"), `${plugin}/package.json`);
  if (raw === null) return null;
  const parsed = assertSafeJsonObject(JSON.parse(raw), `${plugin}/package.json`);
  if (typeof parsed.name !== "string" || parsed.name.trim().length === 0) return null;
  return assertNoControlChars(parsed.name.trim(), `${plugin}/package.json.name`);
}

function unwrapExpr(expr: ts.Expression): ts.Expression {
  let cur = expr;
  while (
    ts.isParenthesizedExpression(cur) ||
    ts.isAsExpression(cur) ||
    ts.isTypeAssertionExpression(cur) ||
    ts.isSatisfiesExpression(cur) ||
    ts.isNonNullExpression(cur)
  ) {
    cur = cur.expression;
  }
  return cur;
}

function collectNamedImports(clause: ts.NamedImports, names: Set<string>): void {
  for (const spec of clause.elements) {
    if (spec.isTypeOnly) continue;
    if ((spec.propertyName?.text ?? spec.name.text) === "uiPlugin") names.add(spec.name.text);
  }
}

function recordContractImport(stmt: ts.Statement, out: UiPluginBindings): void {
  if (!ts.isImportDeclaration(stmt) || !stmt.importClause) return;
  if (stmt.importClause.phaseModifier === ts.SyntaxKind.TypeKeyword) return;
  if (!ts.isStringLiteral(stmt.moduleSpecifier) || stmt.moduleSpecifier.text !== CONTRACT_UI_SPEC) return;
  const bindings = stmt.importClause.namedBindings;
  if (!bindings) return;
  if (ts.isNamedImports(bindings)) collectNamedImports(bindings, out.names);
  else out.namespaces.add(bindings.name.text);
}

function collectUiPluginBindings(sourceFile: ts.SourceFile): UiPluginBindings {
  const out: UiPluginBindings = { names: new Set(), namespaces: new Set() };
  for (const stmt of sourceFile.statements) recordContractImport(stmt, out);
  return out;
}

function isUiPluginCall(expr: ts.Expression, bindings: UiPluginBindings): boolean {
  const target = unwrapExpr(expr);
  if (ts.isIdentifier(target)) return bindings.names.has(target.text);
  return (
    ts.isPropertyAccessExpression(target) &&
    ts.isIdentifier(target.expression) &&
    bindings.namespaces.has(target.expression.text) &&
    target.name.text === "uiPlugin"
  );
}

function readStaticKey(name: ts.PropertyName): string | null {
  return ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name)
    ? name.text
    : null;
}

function readMetaString(expr: ts.Expression): string | null {
  const inner = unwrapExpr(expr);
  if (!ts.isStringLiteral(inner) && !ts.isNoSubstitutionTemplateLiteral(inner)) return null;
  return META_VALUE_RE.test(inner.text) ? inner.text : null;
}

function recordConfigProperty(prop: ts.ObjectLiteralElementLike, out: ExtractedMeta): void {
  if (!ts.isPropertyAssignment(prop)) return;
  const key = readStaticKey(prop.name);
  const val = readMetaString(prop.initializer);
  if (val === null) return;
  if (key === "slot") out.slots.add(val);
  else if (key === "componentId") out.componentIds.add(val);
}

function extractUiPluginMeta(filePath: string, text: string): { slot: string | null; componentIds: string[] } {
  const sourceFile = ts.createSourceFile(filePath, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const bindings = collectUiPluginBindings(sourceFile);
  if (bindings.names.size === 0 && bindings.namespaces.size === 0) return { slot: null, componentIds: [] };
  const out: ExtractedMeta = { slots: new Set(), componentIds: new Set() };
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && isUiPluginCall(node.expression, bindings)) {
      const arg = node.arguments[1] ? unwrapExpr(node.arguments[1]) : null;
      if (arg && ts.isObjectLiteralExpression(arg)) {
        for (const prop of arg.properties) recordConfigProperty(prop, out);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return { slot: [...out.slots].sort()[0] ?? null, componentIds: [...out.componentIds].sort() };
}

function handleDirEntry(entry: fs.Dirent, pluginDir: string, currentDir: string, depth: number, out: string[]): void {
  if (entry.name.startsWith(".") || SKIP_DIRS.has(entry.name)) return;
  const full = path.join(currentDir, entry.name);
  const rel = path.posix.normalize(path.relative(pluginDir, full).replaceAll("\\", "/"));
  if (entry.isSymbolicLink() || !isPathWithinDir(pluginDir, full)) {
    throw new Error(`Symlink rejected in plugin directory: "${rel}"`);
  }
  if (entry.isDirectory()) collectStoryFiles(pluginDir, full, depth + 1, out);
  else if (entry.isFile() && STORY_FILE_RE.test(entry.name)) out.push(assertSafeRelativePath(rel, "story path"));
}

function collectStoryFiles(pluginDir: string, currentDir: string, depth: number, out: string[]): void {
  if (depth > MAX_SCAN_DEPTH) return;
  const entries = fs.readdirSync(currentDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) handleDirEntry(entry, pluginDir, currentDir, depth, out);
}

export function scanPluginDir(pluginsDir: string, plugin: string): PluginScanMeta {
  const pluginDir = path.join(pluginsDir, plugin);
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(pluginDir);
  } catch {
    return emptyMeta();
  }
  if (stat.isSymbolicLink() || !isPathWithinDir(pluginsDir, pluginDir)) {
    throw new Error(`Symlink rejected in plugins directory: "${plugin}"`);
  }
  if (!stat.isDirectory()) return emptyMeta();
  const storyFiles: string[] = [];
  collectStoryFiles(pluginDir, pluginDir, 0, storyFiles);
  const entryPath = path.join(pluginDir, "src", "index.ts");
  const text = readBoundedFileIfSafe(pluginDir, entryPath, `${plugin}/src/index.ts`);
  const parsed = text === null ? { slot: null, componentIds: [] } : extractUiPluginMeta(entryPath, text);
  return { packageName: readPackageName(pluginDir, plugin), ...parsed, storyFiles: storyFiles.sort() };
}
