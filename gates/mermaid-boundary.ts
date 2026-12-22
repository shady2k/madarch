import path from "node:path";
import ts from "typescript";
import * as S from "./scan.ts";

const dir = "plugins/renderer/mermaid/src/";
const client = dir + "worker-client.ts";
const engine = dir + "engine.ts";
const dom = dir + "worker-dom.ts";
const helper = "tests/dom.ts";
const pure = new Set(["text", "flowchart", "erd", "sequence", "safe-ids"].map((name) => dir + name + ".ts"));
const forbidden = new Set([engine, dom, dir + "browser.ts", dir + "bindings.ts", helper]);
const pureGlobals = new Set(["Boolean", "Error", "Map", "Set", "String", "undefined"]);
const externalDom = /(?:^|(?:^|\/)node_modules\/)(?:mermaid|dompurify|@happy-dom\/global-registrator)(?:\/|$)/;
const workerNames = new Set(["Worker", "SharedWorker"]);
const fixedEntry = [
  'const entry = new URL("./engine.ts", import.meta.url);',
  'if (entry.pathname.startsWith("/$bunfs/")) entry.pathname = "/$bunfs/root/plugins/renderer/mermaid/src/engine.js";',
  "return new Worker(entry);",
];
type Scan = { errors: S.Violation[]; imports: Map<string, string[]>; launches: number; fixedEntries: number };

function runtimeSpec(node: ts.Node): string | undefined {
  if (!ts.isImportDeclaration(node) && !ts.isExportDeclaration(node)) return undefined;
  const spec = node.moduleSpecifier;
  return spec && ts.isStringLiteralLike(spec) ? spec.text : undefined;
}

function scanImport(file: string, target: string, spec: string, scan: Scan, line: number): void {
  scan.imports.get(file)?.push(target);
  if (target === helper || target === engine || (target === dom && file !== engine))
    S.add(scan.errors, "G1/mermaid-boundary", file, line, `Private Mermaid entry: ${spec}`);
  if (pure.has(file) && !pure.has(target))
    S.add(scan.errors, "G1/mermaid-boundary", file, line, `Generator runtime import: ${spec}`);
}

function isFixedEntry(node: ts.Node, sf: ts.SourceFile): boolean {
  if (!ts.isFunctionDeclaration(node) || node.name?.text !== "spawnWorker") return false;
  if (node.parameters.length !== 0) return false;
  const statements = node.body?.statements.map((statement) => statement.getText(sf));
  return JSON.stringify(statements) === JSON.stringify(fixedEntry);
}

function workerReference(node: ts.Node): boolean {
  if (ts.isIdentifier(node)) return workerNames.has(node.text);
  return ts.isStringLiteralLike(node) && workerNames.has(node.text);
}
function scanWorker(node: ts.Node, sf: ts.SourceFile, file: string, scan: Scan, permitted?: ts.Node): void {
  if (!workerReference(node)) return;
  if (node === permitted) {
    scan.launches++;
    return;
  }
  S.add(
    scan.errors,
    "G1/mermaid-boundary",
    file,
    S.lineOf(sf, node.getStart(sf)),
    "Only the fixed Mermaid Worker may launch or be referenced as a value",
  );
}

function globalConstructor(program: ts.Program, node: ts.Node): boolean {
  const checker = program.getTypeChecker();
  const symbol = checker.getSymbolAtLocation(node);
  const global = symbol && checker.resolveName(symbol.name, undefined, ts.SymbolFlags.Value, false);
  const declaration = global?.valueDeclaration;
  return symbol === global && !!declaration && program.isSourceFileDefaultLibrary(declaration.getSourceFile());
}
function fixedWorker(sf: ts.SourceFile, scan: Scan, program: ts.Program): ts.Node | undefined {
  const entry = sf.statements.find((node) => isFixedEntry(node, sf));
  if (!entry) return undefined;
  const constructors: ts.Node[] = [];
  function visit(node: ts.Node): void {
    if (ts.isNewExpression(node) && globalConstructor(program, node.expression)) constructors.push(node.expression);
    ts.forEachChild(node, visit);
  }
  visit(entry);
  if (constructors.length !== 2) return undefined;
  scan.fixedEntries++;
  return constructors[1];
}

function ambientReference(checker: ts.TypeChecker, node: ts.Identifier): boolean {
  const parent = node.parent;
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) return false;
  const symbol = checker.getSymbolAtLocation(node);
  if (!symbol || !(symbol.flags & ts.SymbolFlags.Value)) return false;
  return symbol.declarations
    ? symbol.declarations.every((decl) => decl.getSourceFile().isDeclarationFile)
    : symbol.getName() === "globalThis";
}

function typeOnlyImportOrExport(node: ts.Node): boolean {
  if (ts.isImportSpecifier(node) || ts.isExportSpecifier(node)) return node.isTypeOnly;
  if (ts.isImportDeclaration(node)) return node.importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword;
  return ts.isExportDeclaration(node) && node.isTypeOnly;
}
function typeOnly(node: ts.Node): boolean {
  if (ts.isExpressionWithTypeArguments(node)) return false;
  return (
    ts.isTypeNode(node) ||
    ts.isTypeAliasDeclaration(node) ||
    ts.isInterfaceDeclaration(node) ||
    typeOnlyImportOrExport(node)
  );
}

function checkGeneratorGlobals(root: string, program: ts.Program, scan: Scan): void {
  const checker = program.getTypeChecker();
  for (const file of pure) {
    const sf = program.getSourceFile(path.resolve(root, file));
    if (!sf) continue;
    function visit(node: ts.Node): void {
      if (typeOnly(node)) return;
      if (ts.isIdentifier(node) && !pureGlobals.has(node.text) && ambientReference(checker, node))
        S.add(
          scan.errors,
          "G1/mermaid-boundary",
          file,
          S.lineOf(node.getSourceFile(), node.getStart()),
          `Generator ambient dependency: ${node.text}`,
        );
      ts.forEachChild(node, visit);
    }
    visit(sf);
  }
}

function resolve(root: string, file: string, spec: string, opts: ts.CompilerOptions): string {
  if (spec.startsWith("."))
    return S.resolveSpec(root, file, spec, opts) ?? path.posix.join(path.posix.dirname(file), spec);
  return spec.startsWith("@madarch/") ? (S.resolveSpec(root, file, spec, opts) ?? spec) : spec;
}

function scanFile(root: string, file: string, program: ts.Program, scan: Scan): void {
  const checked = file === client ? program.getSourceFile(path.resolve(root, file)) : undefined;
  const sf = checked ?? S.parseTs(root, file);
  const permitted = checked && fixedWorker(checked, scan, program);
  scan.imports.set(file, []);
  function visit(node: ts.Node): void {
    if (typeOnly(node)) return;
    const spec = runtimeSpec(node);
    if (spec !== undefined) {
      const target = externalDom.test(spec) ? spec : resolve(root, file, spec, program.getCompilerOptions());
      scanImport(file, target, spec, scan, S.lineOf(sf, node.getStart(sf)));
    }
    scanWorker(node, sf, file, scan, permitted);
    ts.forEachChild(node, visit);
  }
  visit(sf);
}

function checkServerImports({ imports, errors }: Scan): void {
  const pending = [dir + "index.ts"];
  const visited = new Set<string>();
  for (const file of pending) {
    if (visited.has(file)) continue;
    visited.add(file);
    for (const target of imports.get(file) ?? []) {
      if (forbidden.has(target) || externalDom.test(target))
        S.add(errors, "G1/mermaid-boundary", file, 1, `Server entry reaches ${target}`);
      else if (imports.has(target)) pending.push(target);
    }
  }
}

export function checkMermaidBoundary(root: string, files: readonly string[]): S.Violation[] {
  const entryPoints = files.filter((file) => file === client || pure.has(file));
  const program = ts.createProgram(
    entryPoints.map((file) => path.resolve(root, file)),
    S.loadTsOptions(root),
  );
  const scan: Scan = { errors: [], imports: new Map(), launches: 0, fixedEntries: 0 };
  for (const file of files) if (/^(apps|packages|plugins)\//.test(file)) scanFile(root, file, program, scan);
  checkGeneratorGlobals(root, program, scan);
  if (scan.launches !== 1 || scan.fixedEntries !== 1)
    S.add(scan.errors, "G1/mermaid-boundary", client, 1, "Expected exactly one fixed Worker entry and launch");
  checkServerImports(scan);
  return scan.errors;
}
