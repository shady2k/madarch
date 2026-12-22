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
const ambient =
  /^(document|window|self|globalThis|global|DOMParser|XMLSerializer|Worker|SharedWorker|HTMLElement|SVG.*|Bun|Deno|process|fetch|WebSocket|XMLHttpRequest|Function|eval)$/;
const externalDom = /(?:^|\/node_modules\/)(?:mermaid|dompurify|@happy-dom\/global-registrator)(?:\/|$)/;
const fixedEntry = [
  'const entry = new URL("./engine.ts", import.meta.url);',
  'if (entry.pathname.startsWith("/$bunfs/")) entry.pathname = "/$bunfs/root/plugins/renderer/mermaid/src/engine.js";',
  "return new Worker(entry);",
];
type Scan = { errors: S.Violation[]; imports: Map<string, string[]>; launches: number; fixedEntries: number };

function runtimeSpec(node: ts.Node): string | undefined {
  if (ts.isImportDeclaration(node)) {
    if (node.importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword) return;
  } else if (!ts.isExportDeclaration(node) || node.isTypeOnly) return;
  const spec = node.moduleSpecifier;
  return spec && ts.isStringLiteralLike(spec) ? spec.text : undefined;
}

function forbiddenImport(file: string, target: string): boolean {
  return target === helper || target === engine || (target === dom && file !== engine);
}

function scanImport(file: string, target: string, spec: string, scan: Scan, line: number): void {
  scan.imports.get(file)?.push(target);
  if (forbiddenImport(file, target))
    S.add(scan.errors, "G1/mermaid-boundary", file, line, `Private Mermaid entry: ${spec}`);
  if (pure.has(file) && !pure.has(target))
    S.add(scan.errors, "G1/mermaid-boundary", file, line, `Generator runtime import: ${spec}`);
}

function isFixedEntry(node: ts.Node, sf: ts.SourceFile): boolean {
  if (!ts.isFunctionDeclaration(node) || node.name?.text !== "spawnWorker") return false;
  const statements = node.body?.statements.map((statement) => statement.getText(sf));
  return JSON.stringify(statements) === JSON.stringify(fixedEntry);
}

function scanWorker(node: ts.Node, sf: ts.SourceFile, scan: Scan): void {
  if (sf.fileName === client && isFixedEntry(node, sf)) scan.fixedEntries++;
  if (!ts.isNewExpression(node) || !/\b(?:Shared)?Worker\b/.test(node.expression.getText(sf))) return;
  scan.launches++;
  if (sf.fileName !== client || node.getText(sf) !== "new Worker(entry)")
    S.add(
      scan.errors,
      "G1/mermaid-boundary",
      sf.fileName,
      S.lineOf(sf, node.getStart(sf)),
      "Only the fixed Mermaid Worker may launch",
    );
}

function resolve(root: string, file: string, spec: string, opts: ts.CompilerOptions): string {
  if (spec.startsWith("."))
    return S.resolveSpec(root, file, spec, opts) ?? path.posix.join(path.posix.dirname(file), spec);
  return spec.startsWith("@madarch/") ? (S.resolveSpec(root, file, spec, opts) ?? spec) : spec;
}

function scanFile(root: string, file: string, opts: ts.CompilerOptions, scan: Scan): void {
  const sf = S.parseTs(root, file);
  scan.imports.set(file, []);
  function visit(node: ts.Node): void {
    const spec = runtimeSpec(node);
    if (spec !== undefined)
      scanImport(file, resolve(root, file, spec, opts), spec, scan, S.lineOf(sf, node.getStart(sf)));
    if (pure.has(file) && ts.isIdentifier(node) && ambient.test(node.text))
      S.add(
        scan.errors,
        "G1/mermaid-boundary",
        file,
        S.lineOf(sf, node.getStart(sf)),
        `Generator ambient dependency: ${node.text}`,
      );
    scanWorker(node, sf, scan);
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
  const opts = S.loadTsOptions(root);
  const scan: Scan = { errors: [], imports: new Map(), launches: 0, fixedEntries: 0 };
  for (const file of files) if (/^(apps|packages|plugins)\//.test(file)) scanFile(root, file, opts, scan);
  if (scan.launches !== 1 || scan.fixedEntries !== 1)
    S.add(scan.errors, "G1/mermaid-boundary", client, 1, "Expected exactly one fixed Worker entry and launch");
  checkServerImports(scan);
  return scan.errors;
}
