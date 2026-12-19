import path from "node:path";
import ts from "typescript";
import * as S from "./scan.ts";
import type { Violation } from "./scan.ts";

type Ctx = { root: string; opts: ts.CompilerOptions; out: Violation[] };
const set = (s: string): ReadonlySet<string> => new Set(s ? s.split(",").map((x) => `${x}.ts`) : []);
const DAG: Record<string, ReadonlySet<string>> = {
  "bootstrap.ts": set("supervisor,activation,lifecycle,health,observability"),
  "supervisor.ts": set("lifecycle,health,observability"),
  "activation.ts": set("lifecycle,health,observability"),
  "lifecycle.ts": set("composition,capabilities,observability"),
  "composition.ts": set("capabilities"),
  "capabilities.ts": set(""),
  "health.ts": set(""),
  "observability.ts": set(""),
};
const PKG_EXPORTS: Record<string, Record<string, string>> = {
  "packages/kernel/package.json": { ".": "./src/bootstrap.ts" },
  "packages/plugin-api/package.json": { ".": "./src/index.ts" },
};
const SYMBOLS: Record<string, ReadonlySet<string>> = {
  "packages/kernel/src/bootstrap.ts": new Set("createKernel,Kernel,KernelOptions,KernelHealth".split(",")),
  "packages/plugin-api/src/index.ts": new Set(
    "Plugin,PluginContext,PluginManifest,ServiceToken,Migration,Logger,ExtensionPoint,Disposable".split(","),
  ),
};
function checkDynamic(sf: ts.SourceFile, out: Violation[]): void {
  const visit = (n: ts.Node): void => {
    const dyn = ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword;
    const req = ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "require";
    if (dyn || req) S.add(out, "G1/no-dynamic-import", sf.fileName, S.lineOf(sf, n.getStart(sf)), "Dynamic");
    ts.forEachChild(n, visit);
  };
  visit(sf);
}
function kernelTarget(spec: string, res: string | null): string | null {
  if (res?.startsWith("packages/kernel/src/")) return path.basename(res);
  return spec.startsWith(".") || spec.startsWith("@madarch/kernel")
    ? `${path.basename(spec).replace(/\.(ts|mts|cts)$/, "")}.ts`
    : null;
}
function checkDag(file: string, spec: string, res: string | null, line: number, out: Violation[]): void {
  if (!file.startsWith("packages/kernel/src/")) return;
  const tgt = kernelTarget(spec, res);
  const ok = DAG[path.basename(file)];
  if (ok && tgt && tgt in DAG && !ok.has(tgt)) S.add(out, "G1/kernel-dag", file, line, tgt);
}
function isDeep(file: string, spec: string, res: string | null): boolean {
  const pkg = `${file.split("/").slice(0, 2).join("/")}/`;
  const deepRes = res !== null && /^packages\/(kernel|plugin-api)\/src\//.test(res) && !res.startsWith(pkg);
  const deepSpec = /^@madarch\/[^/]+\/.+/.test(spec) || /packages\/(kernel|plugin-api)\/src\//.test(spec);
  return (deepRes && !(res in SYMBOLS)) || (deepSpec && !spec.includes(pkg));
}
function checkContracts(
  f: string,
  spec: string,
  res: string | null,
  ln: number,
  typeOnly: boolean,
  out: Violation[],
): void {
  if (!f.startsWith("packages/contracts/") || typeOnly) return;
  if (spec.includes("plugin-api") || Boolean(res?.startsWith("packages/plugin-api/"))) {
    S.add(out, "G1/contracts-type-only", f, ln, "type");
  }
}
function checkSpec(ctx: Ctx, file: string, spec: string, line: number, typeOnly: boolean): void {
  const res = S.resolveSpec(ctx.root, file, spec, ctx.opts);
  if (isDeep(file, spec, res)) S.add(ctx.out, "G2/no-deep-import", file, line, spec);
  checkContracts(file, spec, res, line, typeOnly, ctx.out);
  const sdk = file.startsWith("packages/plugin-api/") || file.startsWith("packages/contracts/");
  if (sdk && `${spec} ${res ?? ""}`.includes("cordis")) S.add(ctx.out, "G2/no-cordis-leak", file, line, "cordis");
  checkDag(file, spec, res, line, ctx.out);
}
function exportedDeclNames(st: ts.Statement): string[] {
  if (ts.isVariableStatement(st)) {
    return st.declarationList.declarations.flatMap((d) => (ts.isIdentifier(d.name) ? [d.name.text] : []));
  }
  if ("name" in st && st.name && ts.isIdentifier(st.name as ts.Node)) return [(st.name as ts.Identifier).text];
  return [];
}
function exportedNames(st: ts.Statement): string[] {
  if (ts.isExportDeclaration(st)) {
    return st.exportClause && ts.isNamedExports(st.exportClause)
      ? st.exportClause.elements.map((e) => e.name.text)
      : ["*"];
  }
  const mods = ts.canHaveModifiers(st) ? ts.getModifiers(st) : undefined;
  if (!mods?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) return [];
  return mods.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword) ? ["default"] : exportedDeclNames(st);
}
function checkSurface(
  file: string,
  st: ts.Statement,
  allowed: ReadonlySet<string>,
  ln: number,
  out: Violation[],
): void {
  for (const n of exportedNames(st)) {
    if (!allowed.has(n) || /__forTest|ForTest|TestOnly|__test/i.test(n)) S.add(out, "G2/public-surface", file, ln, n);
  }
}
function checkWildcard(exp: unknown, file: string, out: Violation[]): void {
  if (typeof exp !== "object" || exp === null) return;
  for (const [k, v] of Object.entries(exp as Record<string, unknown>)) {
    if (k.includes("*") || (typeof v === "string" && v.includes("*"))) S.add(out, "G2/closed-exports", file, 1, k);
  }
}
function checkPkgExports(ctx: Ctx, file: string): void {
  const exp = S.readJson(path.join(ctx.root, file)).exports;
  const expected = PKG_EXPORTS[file];
  if (!expected) checkWildcard(exp, file, ctx.out);
  else if (JSON.stringify(exp) !== JSON.stringify(expected)) S.add(ctx.out, "G2/closed-exports", file, 1, file);
}
function specOf(st: ts.Statement): { spec: string; typeOnly: boolean } | null {
  if (ts.isImportDeclaration(st) && ts.isStringLiteral(st.moduleSpecifier)) {
    return { spec: st.moduleSpecifier.text, typeOnly: st.importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword };
  }
  if (ts.isExportDeclaration(st) && st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier)) {
    return { spec: st.moduleSpecifier.text, typeOnly: st.isTypeOnly };
  }
  return null;
}
function checkTsFile(ctx: Ctx, f: string): void {
  const sf = S.parseTs(ctx.root, f);
  checkDynamic(sf, ctx.out);
  const allowed = SYMBOLS[f];
  for (const st of sf.statements) {
    const ln = S.lineOf(sf, st.getStart(sf));
    const sp = specOf(st);
    if (sp) checkSpec(ctx, f, sp.spec, ln, sp.typeOnly);
    if (allowed) checkSurface(f, st, allowed, ln, ctx.out);
  }
}
export function runG1G2(root: string): Violation[] {
  const ctx: Ctx = { root, opts: S.loadTsOptions(root), out: [] };
  for (const f of S.walkFiles(root, S.TS_EXTS))
    if (!f.startsWith("tests/") && !f.startsWith("gates/")) checkTsFile(ctx, f);
  for (const f of S.walkFiles(root, new Set([".json"]))) {
    if (path.basename(f) === "package.json" && f !== "package.json") checkPkgExports(ctx, f);
  }
  return ctx.out;
}
