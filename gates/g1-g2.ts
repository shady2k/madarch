import { runFillBoundary } from "./fill-boundary.ts";
import path from "node:path";
import ts from "typescript";
import { checkAppsBoundary } from "./apps-boundary.ts";
import { NODE_BUILTINS, NODE_BUILTIN_DIRS } from "./entity-policy.ts";
import { isFillBuiltinAllowed } from "./fill-policy.ts";
import * as P from "./policy.ts";
import type { PackagePolicy } from "./policy.ts";
import * as S from "./scan.ts";
type Edge = { to: string; line: number };
type Ctx = { root: string; opts: ts.CompilerOptions; out: S.Violation[]; edges: Map<string, Edge[]> };
const set = (s: string): ReadonlySet<string> => new Set(s ? s.split(",").map((x) => `${x}.ts`) : []);
const DAG: Record<string, ReadonlySet<string>> = {
  "bootstrap.ts": set("supervisor,activation,lifecycle,health,observability,tracing"),
  "supervisor.ts": set("lifecycle,health,observability"),
  "activation.ts": set("lifecycle,health,observability,tracing"),
  "lifecycle.ts": set("composition,capabilities,observability,tracing"),
  "composition.ts": set("capabilities,observability,tracing"),
  "tracing.ts": set("observability"),
  "capabilities.ts": set(""),
  "health.ts": set(""),
  "observability.ts": set(""),
};
function checkDynamic(sf: ts.SourceFile, out: S.Violation[]): void {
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
    ? `${path.basename(spec).replace(/\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/, "")}.ts`
    : null;
}
function checkDag(file: string, spec: string, res: string | null, line: number, out: S.Violation[]): void {
  if (!file.startsWith("packages/kernel/src/")) return;
  const tgt = kernelTarget(spec, res);
  const ok = DAG[path.basename(file)];
  if (ok && tgt && tgt in DAG && !ok.has(tgt)) S.add(out, "G1/kernel-dag", file, line, tgt);
}
function externalPkg(spec: string, res: string | null): string {
  const raw = P.nodeModulesPkg(res);
  const specPkg = P.npmNameOf(spec);
  return raw === `@types/${specPkg}` ? specPkg : (raw ?? specPkg);
}
const isAllowedNodeBuiltin = (pol: PackagePolicy, f: string, spec: string): boolean =>
  (spec === "node:async_hooks" && f === "packages/kernel/src/tracing.ts") ||
  (NODE_BUILTIN_DIRS.has(pol.dir) && NODE_BUILTINS.has(spec) && (pol.dir !== "apps/madarch" || spec !== "node:fs"));
function checkExternal(ctx: Ctx, f: string, pol: PackagePolicy, spec: string, res: string | null, ln: number): void {
  if (isAllowedNodeBuiltin(pol, f, spec) || isFillBuiltinAllowed(pol.dir, spec)) return;
  if (P.isSdkOrContract(pol.dir) && `${spec} ${res ?? ""}`.includes("cordis")) {
    S.add(ctx.out, "G2/no-cordis-leak", f, ln, "cordis");
    return;
  }
  const pkg = externalPkg(spec, res);
  if (!P.isExternalAllowed(pol, f, pkg)) S.add(ctx.out, "G1/external-dep", f, ln, pkg);
}
function checkCrossPkg(
  ctx: Ctx,
  f: string,
  pol: PackagePolicy,
  spec: string,
  res: string | null,
  ln: number,
  typeOnly: boolean,
  tgtDir: string,
): void {
  if (!P.POLICY_BY_DIR.has(tgtDir)) {
    S.add(ctx.out, "G1/unknown-package", f, ln, spec);
    return;
  }
  if (P.isDeepImport(pol.dir, spec, res, tgtDir)) S.add(ctx.out, "G2/no-deep-import", f, ln, spec);
  if (!pol.internal.has(tgtDir)) S.add(ctx.out, "G1/package-boundary", f, ln, `${pol.dir}->${tgtDir}`);
  else if (pol.typeOnlyInternal && !typeOnly) S.add(ctx.out, "G1/contracts-type-only", f, ln, spec);
}
function checkSpec(ctx: Ctx, f: string, pol: PackagePolicy, spec: string, ln: number, typeOnly: boolean): void {
  const res = S.resolveSpec(ctx.root, f, spec, ctx.opts);
  if (res && P.isProductPath(res)) (ctx.edges.get(f) ?? ctx.edges.set(f, []).get(f))?.push({ to: res, line: ln });
  const tgtDir = P.resolveTargetDir(f, spec, res);
  if (tgtDir === null) {
    checkExternal(ctx, f, pol, spec, res, ln);
    return;
  }
  if (tgtDir === pol.dir) {
    if (/^@madarch\/[^/]+\/.+/.test(spec)) S.add(ctx.out, "G2/no-deep-import", f, ln, spec);
    checkDag(f, spec, res, ln, ctx.out);
    return;
  }
  checkCrossPkg(ctx, f, pol, spec, res, ln, typeOnly, tgtDir);
}
function bindingNames(n: ts.BindingName): string[] {
  if (ts.isIdentifier(n)) return [n.text];
  return n.elements.flatMap((e) => (ts.isOmittedExpression(e) ? [] : bindingNames(e.name)));
}
function declNames(st: ts.Statement): string[] {
  if (ts.isVariableStatement(st)) return st.declarationList.declarations.flatMap((d) => bindingNames(d.name));
  return "name" in st && st.name && ts.isIdentifier(st.name as ts.Node) ? [(st.name as ts.Identifier).text] : [];
}
function exportedNames(st: ts.Statement): string[] {
  if (ts.isExportDeclaration(st)) {
    return st.exportClause && ts.isNamedExports(st.exportClause)
      ? st.exportClause.elements.map((e) => e.name.text)
      : ["*"];
  }
  const mods = ts.canHaveModifiers(st) ? ts.getModifiers(st) : undefined;
  if (!mods?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) return [];
  return mods.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword) ? ["default"] : declNames(st);
}
function checkSurface(
  file: string,
  st: ts.Statement,
  allowed: ReadonlySet<string>,
  ln: number,
  out: S.Violation[],
): void {
  for (const n of exportedNames(st)) {
    if (!allowed.has(n) || /__forTest|ForTest|TestOnly|__test/i.test(n)) S.add(out, "G2/public-surface", file, ln, n);
  }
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
function checkStatements(ctx: Ctx, f: string, sf: ts.SourceFile, pol: PackagePolicy): void {
  const allowed = P.POLICY_BY_ENTRY.get(f)?.symbols;
  for (const st of sf.statements) {
    const ln = S.lineOf(sf, st.getStart(sf));
    const sp = specOf(st);
    if (sp) checkSpec(ctx, f, pol, sp.spec, ln, sp.typeOnly);
    if (allowed) checkSurface(f, st, allowed, ln, ctx.out);
  }
}
function checkTsFile(ctx: Ctx, f: string): void {
  const sf = S.parseTs(ctx.root, f);
  checkDynamic(sf, ctx.out);
  if (!P.isProductPath(f)) return;
  const dir = P.packageDirOf(f);
  const pol = dir ? P.POLICY_BY_DIR.get(dir) : undefined;
  if (!pol) S.add(ctx.out, "G1/unknown-package", f, 1, dir ?? f);
  else checkStatements(ctx, f, sf, pol);
}
function checkCycles(edges: Map<string, Edge[]>, out: S.Violation[]): void {
  const state = new Map<string, 1 | 2>();
  const dfs = (u: string): void => {
    state.set(u, 1);
    for (const { to, line } of edges.get(u) ?? []) {
      const s = state.get(to);
      if (s === 1) S.add(out, "G1/no-cycle", u, line, `${u}->${to}`);
      else if (s === undefined) dfs(to);
    }
    state.set(u, 2);
  };
  for (const f of [...edges.keys()].sort()) if (state.get(f) === undefined) dfs(f);
}
function checkPkgJson(ctx: Ctx, f: string): void {
  const dir = path.dirname(f);
  const pol = P.POLICY_BY_DIR.get(dir);
  if (!pol) S.add(ctx.out, "G1/unknown-package", f, 1, dir);
  else
    for (const [rule, msg] of P.checkManifest(f, S.readJson(path.join(ctx.root, f)), pol))
      S.add(ctx.out, rule, f, 1, msg);
}
export function runG1G2(root: string): S.Violation[] {
  const ctx: Ctx = { root, opts: S.loadTsOptions(root), out: [], edges: new Map() };
  const files = S.walkFiles(root, S.TS_EXTS);
  for (const f of files) if (!f.startsWith("tests/") && !f.startsWith("gates/")) checkTsFile(ctx, f);
  checkCycles(ctx.edges, ctx.out);
  for (const f of S.walkFiles(root, new Set([".json"])))
    if (path.basename(f) === "package.json" && f !== "package.json") checkPkgJson(ctx, f);
  return ctx.out.concat(checkAppsBoundary(root, files, ctx.opts), runFillBoundary(root, files));
}
