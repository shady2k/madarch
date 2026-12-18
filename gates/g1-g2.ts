import path from "node:path";
import ts from "typescript";
import { add, lineOf, parseTs, readJson, walkFiles, type Violation } from "./scan.ts";

const TS_EXTS = new Set([".ts", ".mts", ".cts"]);
const DAG: Record<string, ReadonlySet<string>> = {
  "bootstrap.ts": new Set(["supervisor.ts", "activation.ts", "lifecycle.ts", "health.ts", "observability.ts"]),
  "supervisor.ts": new Set(["lifecycle.ts", "health.ts", "observability.ts"]),
  "activation.ts": new Set(["lifecycle.ts", "health.ts", "observability.ts"]),
  "lifecycle.ts": new Set(["composition.ts", "capabilities.ts", "observability.ts"]),
  "composition.ts": new Set(["capabilities.ts"]),
  "capabilities.ts": new Set(),
  "health.ts": new Set(),
  "observability.ts": new Set(),
};

function checkDynamic(sf: ts.SourceFile, out: Violation[]): void {
  const visit = (node: ts.Node): void => {
    const dyn = ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword;
    const req = ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "require";
    if (dyn || req)
      add(out, "G1/no-dynamic-import", sf.fileName, lineOf(sf, node.getStart(sf)), "Dynamic import/require");
    ts.forEachChild(node, visit);
  };
  visit(sf);
}

function checkKernelDag(file: string, spec: string, line: number, out: Violation[]): void {
  if (!file.startsWith("packages/kernel/src/") || (!spec.startsWith(".") && !spec.startsWith("@madarch/kernel")))
    return;
  const target = `${path.basename(spec).replace(/\.tsx?$/, "")}.ts`;
  const allowed = DAG[path.basename(file)];
  if (allowed && target in DAG && !allowed.has(target))
    add(out, "G1/kernel-dag", file, line, `Disallowed DAG: ${target}`);
}

function checkDeepAndSdk(file: string, spec: string, line: number, out: Violation[]): void {
  const same = spec.includes(`${file.split("/").slice(0, 2).join("/")}/`);
  const isDeep = /^@madarch\/[^/]+\/.+/.test(spec) || /packages\/(kernel|plugin-api)\/src\//.test(spec);
  if (isDeep && !same) add(out, "G2/no-deep-import", file, line, `Deep import: ${spec}`);
  const isSdk = file.startsWith("packages/plugin-api/") || file.startsWith("packages/contracts/");
  if (isSdk && spec.includes("cordis")) add(out, "G2/no-cordis-leak", file, line, "Cordis leak into SDK");
}

function checkSpec(file: string, spec: string, line: number, isTypeOnly: boolean, out: Violation[]): void {
  if (file.startsWith("packages/contracts/") && spec.includes("plugin-api") && !isTypeOnly) {
    add(out, "G1/contracts-type-only", file, line, "Contracts must use import type");
  }
  checkDeepAndSdk(file, spec, line, out);
  checkKernelDag(file, spec, line, out);
}

function checkSurfaceExport(sf: ts.SourceFile, stmt: ts.Statement, line: number, out: Violation[]): void {
  if (!ts.canHaveModifiers(stmt)) return;
  const hasExp = ts.getModifiers(stmt)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
  if (hasExp && /__forTest|ForTest|TestOnly|__test/i.test(stmt.getText(sf))) {
    add(out, "G2/public-surface", sf.fileName, line, "Test-only export forbidden");
  }
}

function checkStatement(sf: ts.SourceFile, stmt: ts.Statement, isEntry: boolean, out: Violation[]): void {
  const line = lineOf(sf, stmt.getStart(sf));
  if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
    const typeOnly = stmt.importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword;
    checkSpec(sf.fileName, stmt.moduleSpecifier.text, line, typeOnly, out);
  } else if (ts.isExportDeclaration(stmt) && stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)) {
    checkSpec(sf.fileName, stmt.moduleSpecifier.text, line, stmt.isTypeOnly, out);
  }
  if (isEntry) checkSurfaceExport(sf, stmt, line, out);
}

function checkPkgExports(root: string, file: string, out: Violation[]): void {
  const exp = readJson(path.join(root, file)).exports;
  const entries: Array<[string, unknown]> =
    typeof exp === "string"
      ? [[".", exp]]
      : typeof exp === "object" && exp !== null
        ? Object.entries(exp as Record<string, unknown>)
        : [];
  for (const [k, v] of entries) {
    if (k.includes("*") || (typeof v === "string" && v.includes("*")))
      add(out, "G2/closed-exports", file, 1, `Wildcard: ${k}`);
  }
}

function checkTsFile(root: string, file: string, out: Violation[]): void {
  const sf = parseTs(root, file);
  checkDynamic(sf, out);
  const isEntry = file === "packages/kernel/src/bootstrap.ts" || file === "packages/plugin-api/src/index.ts";
  for (const stmt of sf.statements) checkStatement(sf, stmt, isEntry, out);
}

export function runG1G2(root: string): Violation[] {
  const out: Violation[] = [];
  for (const f of walkFiles(root, TS_EXTS)) {
    if (!f.startsWith("tests/") && !f.startsWith("gates/")) checkTsFile(root, f, out);
  }
  for (const f of walkFiles(root, new Set([".json"]))) {
    if (path.basename(f) === "package.json" && f !== "package.json") checkPkgExports(root, f, out);
  }
  return out;
}
