import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import * as S from "./scan.ts";

// The dependency-cruiser config is trusted tooling, not runtime product code.
function loadsStorageRules(sf: ts.SourceFile, node: ts.Node): boolean {
  if (sf.fileName !== ".dependency-cruiser.cjs" || !ts.isPropertyAccessExpression(node.parent)) return false;
  const access = node.parent;
  if (access.name !== node || !ts.isIdentifier(access.expression) || access.expression.text !== "module") return false;
  return callsStorageRules(access.parent, access);
}

function callsStorageRules(call: ts.Node, access: ts.PropertyAccessExpression): boolean {
  if (!ts.isCallExpression(call) || call.expression !== access || call.arguments.length !== 1) return false;
  const spec = call.arguments[0];
  return !!spec && ts.isStringLiteral(spec) && spec.text === "./gates/storage-dependencies.cjs";
}

export function checkDynamic(sf: ts.SourceFile, out: S.Violation[]): void {
  const visit = (n: ts.Node): void => {
    const dyn = ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword;
    const req = ts.isIdentifier(n) && n.text === "require" && !loadsStorageRules(sf, n);
    const importEquals = ts.isImportEqualsDeclaration(n) && ts.isExternalModuleReference(n.moduleReference);
    if (dyn || req || importEquals)
      S.add(out, "G1/no-dynamic-import", sf.fileName, S.lineOf(sf, n.getStart(sf)), "Dynamic");
    ts.forEachChild(n, visit);
  };
  visit(sf);
}

const ambientIo = new Set([
  "Bun",
  "Deno",
  "process",
  "global",
  "globalThis",
  "fetch",
  "XMLHttpRequest",
  "WebSocket",
  "EventSource",
  "Worker",
  "SharedWorker",
  "eval",
  "Function",
  "AsyncFunction",
]);

function cryptoImport(node: ts.ImportDeclaration): boolean {
  const clause = node.importClause;
  if (!clause || clause.name) return false;
  const bindings = clause.namedBindings;
  if (!bindings || !ts.isNamedImports(bindings) || bindings.elements.length !== 1) return false;
  const [binding] = bindings.elements;
  return binding !== undefined && binding.name.text === "createHash" && !binding.propertyName;
}
function referencesCrypto(node: ts.Node): node is ts.ImportDeclaration | ts.ExportDeclaration {
  if (!ts.isImportDeclaration(node) && !ts.isExportDeclaration(node)) return false;
  const spec = node.moduleSpecifier;
  return spec !== undefined && ts.isStringLiteralLike(spec) && spec.text === "node:crypto";
}
const isExtractor = (file: string): boolean => /^plugins\/fill\/(repo|markdown|db-schema)\//.test(file);
export function checkExtractorIo(sf: ts.SourceFile, out: S.Violation[]): void {
  if (!isExtractor(sf.fileName)) return;
  function visit(node: ts.Node): void {
    if (ts.isIdentifier(node) && ambientIo.has(node.text))
      S.add(out, "io-boundary/ambient", sf.fileName, S.lineOf(sf, node.getStart(sf)), node.text);
    if (referencesCrypto(node) && (!ts.isImportDeclaration(node) || !cryptoImport(node)))
      S.add(out, "io-boundary/import", sf.fileName, S.lineOf(sf, node.getStart(sf)), "Only createHash may be imported");
    ts.forEachChild(node, visit);
  }
  visit(sf);
}

const pureGlobals = new Set([
  "Array",
  "Boolean",
  "Date",
  "Error",
  "Infinity",
  "JSON",
  "Map",
  "Math",
  "NaN",
  "Number",
  "Object",
  "Promise",
  "RegExp",
  "Set",
  "String",
  "Symbol",
  "SyntaxError",
  "TypeError",
  "decodeURIComponent",
  "encodeURIComponent",
  "parseFloat",
  "parseInt",
  "undefined",
]);

function ambientReference(checker: ts.TypeChecker, node: ts.Identifier): boolean {
  const parent = node.parent;
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) return false;
  const symbol = checker.getSymbolAtLocation(node);
  return (
    symbol !== undefined &&
    (symbol.flags & ts.SymbolFlags.Value) !== 0 &&
    symbol.declarations?.every((decl) => decl.getSourceFile().isDeclarationFile) === true
  );
}
function extractorCoverage(root: string, files: ReadonlySet<string>): S.Violation[] {
  const out: S.Violation[] = [];
  for (const name of ["repo", "markdown", "db-schema"]) {
    const directory = `plugins/fill/${name}/src`;
    const absolute = path.join(root, directory);
    const expected = fs.existsSync(absolute) ? S.walkFiles(absolute, S.CODE_EXTS) : [];
    if (!expected.length) S.add(out, "io-boundary/coverage", directory, 1, "No extractor source files");
    for (const file of expected) {
      const relative = `${directory}/${file}`;
      if (!files.has(relative)) S.add(out, "io-boundary/coverage", relative, 1, "Extractor file was not scanned");
    }
  }
  return out;
}
export function checkExtractorGlobals(
  root: string,
  files: readonly string[],
  options: ts.CompilerOptions,
  requireCoverage = true,
): S.Violation[] {
  const extractors = files.filter(isExtractor);
  const out = requireCoverage ? extractorCoverage(root, new Set(extractors)) : [];
  if (!extractors.length) return out;
  const program = ts.createProgram(
    extractors.map((file) => path.resolve(root, file)),
    options,
  );
  const checker = program.getTypeChecker();
  for (const file of extractors) {
    const source = program.getSourceFile(path.resolve(root, file));
    if (!source) {
      S.add(out, "io-boundary/coverage", file, 1, "Extractor file was omitted by TypeScript");
      continue;
    }
    if (source.isDeclarationFile) continue;
    const visit = (node: ts.Node): void => {
      if (ts.isTypeNode(node)) return;
      if (ts.isIdentifier(node) && !pureGlobals.has(node.text) && ambientReference(checker, node))
        S.add(out, "io-boundary/global", file, S.lineOf(source, node.getStart(source)), node.text);
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return out;
}
