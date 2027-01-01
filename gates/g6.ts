import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { isLocaleDictionary, LOCALE_FILE } from "./locale-format.ts";
import * as P from "./policy.ts";
import * as S from "./scan.ts";
import type { Violation } from "./scan.ts";

const budgetSchema = z.object({
  prodLines: z.number(),
  totalLines: z.number(),
  files: z.number(),
});
const limitsSchema = z.object({
  fileMaxLines: z.number(),
  testFileMaxLines: z.number(),
  kernelMaxLines: z.number(),
  pluginApiMaxLines: z.number(),
  packageMaxLines: z.record(z.string(), z.number()),
  kernelFileLimits: z.record(z.string(), z.number()),
  pr1: budgetSchema,
  prNext: budgetSchema,
  depWhitelist: z.record(z.string(), z.array(z.string())),
});
type Limits = z.infer<typeof limitsSchema>;
const TEST_RE = /\.test\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const PROD_RE = /^(packages|plugins|apps)\/.+\.(ts|tsx|mts|cts|js|jsx|mjs|cjs|sql)$/;
const PROD_DIR_RE = /^(packages|plugins|apps)\//;
const DEP_FIELDS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"] as const;
const countLines = (p: string): number => {
  const t = fs.readFileSync(p, "utf8");
  return t.length === 0 ? 0 : t.replace(/\n$/, "").split("\n").length;
};
const isPgSql = (f: string): boolean => path.extname(f) === ".sql" && P.packageDirOf(f) === "plugins/storage/postgres";
const isThemeCss = (f: string): boolean =>
  path.extname(f) === ".css" && P.packageDirOf(f)?.startsWith("plugins/ui/theme-") === true;
const THEME_FONT_EXTS = new Set([".woff2", ".txt", ".md"]);
const isThemeFontAsset = (f: string): boolean => {
  const dir = P.packageDirOf(f);
  return (
    dir?.startsWith("plugins/ui/theme-") === true &&
    f.startsWith(`${dir}/src/fonts/`) &&
    THEME_FONT_EXTS.has(path.extname(f))
  );
};
function checkKernelFile(file: string, n: number, lim: Limits, out: Violation[]): void {
  const kMax = path.dirname(file) === "packages/kernel/src" ? lim.kernelFileLimits[path.basename(file)] : undefined;
  if (kMax === undefined) S.add(out, "G6/kernel-allowed-files", file, 1, file);
  else if (n > kMax) S.add(out, "G6/kernel-file-lines", file, n, `${String(n)}>${String(kMax)}`);
}
function checkSingleFile(file: string, n: number, lim: Limits, out: Violation[]): void {
  const isTest = file.startsWith("tests/") || TEST_RE.test(file);
  if (isTest && file.startsWith("packages/kernel/")) S.add(out, "G6/no-test-in-kernel", file, 1, "test");
  const max = isTest ? lim.testFileMaxLines : lim.fileMaxLines;
  if (n > max) S.warn(out, isTest ? "G6/test-file-lines" : "G6/file-lines", file, n, `${String(n)}>${String(max)}`);
  if (file.startsWith("packages/kernel/")) checkKernelFile(file, n, lim, out);
}
function checkPackageTotals(pkgTot: Map<string, number>, lim: Limits, out: Violation[]): void {
  const kTot = pkgTot.get("packages/kernel") ?? 0;
  const apiTot = pkgTot.get("packages/plugin-api") ?? 0;
  if (kTot > lim.kernelMaxLines) S.add(out, "G6/kernel-total-lines", "packages/kernel", 1, String(kTot));
  if (apiTot > lim.pluginApiMaxLines) S.add(out, "G6/plugin-api-total-lines", "packages/plugin-api", 1, String(apiTot));
  for (const [dir, max] of Object.entries(lim.packageMaxLines)) {
    const tot = pkgTot.get(dir) ?? 0;
    if (tot > max) S.warn(out, "G6/package-total-lines", dir, 1, `${String(tot)}>${String(max)}`);
  }
}
const inPkgBudget = (pkgDir: string | null, f: string, lim: Limits): pkgDir is string =>
  pkgDir !== null && (Object.hasOwn(lim.packageMaxLines, pkgDir) || f !== `${pkgDir}/package.json`);
function recordFileSize(root: string, f: string, lim: Limits, pkgTot: Map<string, number>, out: Violation[]): void {
  const pkgDir = P.packageDirOf(f);
  const isCode = S.CODE_EXTS.has(path.extname(f)) || isPgSql(f);
  const inPkg = inPkgBudget(pkgDir, f, lim);
  if (!isCode && !inPkg) return;
  const n = countLines(path.join(root, f));
  if (isCode) checkSingleFile(f, n, lim, out);
  if (inPkg) pkgTot.set(pkgDir, (pkgTot.get(pkgDir) ?? 0) + n);
}
function checkSizes(root: string, lim: Limits, out: Violation[]): void {
  const pkgTot = new Map<string, number>();
  for (const f of S.walkFiles(root)) recordFileSize(root, f, lim, pkgTot, out);
  checkPackageTotals(pkgTot, lim, out);
}
function isAllowedProductFormat(root: string, f: string): boolean {
  const tag = LOCALE_FILE.exec(f)?.[1];
  if (tag !== undefined) return isLocaleDictionary(root, f, tag);
  return (
    path.basename(f) === "package.json" ||
    S.STRICT_EXTS.has(path.extname(f)) ||
    isPgSql(f) ||
    isThemeCss(f) ||
    isThemeFontAsset(f)
  );
}

function checkProductFormats(root: string, out: Violation[]): void {
  for (const f of S.walkFiles(root)) {
    if (!PROD_DIR_RE.test(f) || isAllowedProductFormat(root, f)) continue;
    S.add(out, "G6/unsupported-format", f, 1, path.extname(f) || path.basename(f));
  }
}
function parseDepMap(list: string[]): Map<string, string> {
  const m = new Map<string, string>();
  for (const entry of list) {
    const at = entry.lastIndexOf("@");
    if (at > 0) m.set(entry.slice(0, at), entry.slice(at + 1));
  }
  return m;
}
const wildcardFor = (dir: string): string => (dir.startsWith("plugins/") ? "plugins/*/*" : `${path.dirname(dir)}/*`);
function allowedFor(file: string, field: string, wl: Record<string, string[]>): Map<string, string> {
  if (file === "package.json")
    return field === "devDependencies" ? parseDepMap(wl.rootDev ?? []) : new Map<string, string>();
  if (field !== "dependencies") return new Map<string, string>();
  const dir = path.dirname(file);
  const wild = wildcardFor(dir);
  const list = Object.hasOwn(wl, dir) ? wl[dir] : Object.hasOwn(wl, wild) ? wl[wild] : [];
  return parseDepMap(list ?? []);
}
function isAllowedPkgDep(
  file: string,
  field: string,
  dep: string,
  ver: S.JsonValue | undefined,
  allowed: Map<string, string>,
): boolean {
  if (file !== "package.json" && field === "dependencies" && dep.startsWith("@madarch/")) {
    return P.isAllowedInternalDep(path.dirname(file), dep, ver);
  }
  return typeof ver === "string" && allowed.get(dep) === ver;
}
function checkPkgDeps(root: string, file: string, wl: Record<string, string[]>, out: Violation[]): void {
  const pkg = S.readJson(path.join(root, file));
  for (const field of DEP_FIELDS) {
    const allowed = allowedFor(file, field, wl);
    for (const [dep, ver] of Object.entries((pkg[field] ?? {}) as S.JsonObject)) {
      if (!isAllowedPkgDep(file, field, dep, ver, allowed)) S.add(out, "G6/dep-whitelist", file, 1, `${field}:${dep}`);
    }
  }
}
const isProd = (f: string): boolean => PROD_RE.test(f) && !TEST_RE.test(f);
function parseNumstat(raw: string): { total: number; prod: number; files: number } {
  let [total, prod, files] = [0, 0, 0];
  for (const row of raw.trim().split("\n").filter(Boolean)) {
    const [a = "0", d = "0", file = ""] = row.split("\t");
    if (file === "bun.lock") continue;
    files += 1;
    const n = Number(a) + Number(d);
    if (Number.isNaN(n)) continue;
    total += n;
    if (isProd(file)) prod += n;
  }
  return { total, prod, files };
}
function checkDiffBudget(root: string, baseRef: string, lim: Limits): Violation[] {
  const git = (...a: string[]): string => execFileSync("git", ["-C", root, ...a], { encoding: "utf8" });
  const { total, prod, files } = parseNumstat(git("diff", "--numstat", `${baseRef}..HEAD`));
  const b = git("ls-tree", "-r", "--name-only", baseRef).trim().length > 0 ? lim.prNext : lim.pr1;
  const out: Violation[] = [];
  if (prod > b.prodLines) S.warn(out, "G6/pr-prod-lines", "git-diff", 1, `${String(prod)}>${String(b.prodLines)}`);
  if (total > b.totalLines) S.warn(out, "G6/pr-diff-lines", "git-diff", 1, `${String(total)}>${String(b.totalLines)}`);
  if (files > b.files) S.warn(out, "G6/pr-diff-files", "git-diff", 1, `${String(files)}>${String(b.files)}`);
  return out;
}
export function runG6(root: string, baseRef?: string | null): Violation[] {
  const lim = limitsSchema.parse(JSON.parse(fs.readFileSync(path.join(root, "gates/limits.json"), "utf8")) as unknown);
  const out: Violation[] = [];
  checkSizes(root, lim, out);
  checkProductFormats(root, out);
  for (const f of S.walkFiles(root, new Set([".json"]))) {
    if (path.basename(f) === "package.json" && !LOCALE_FILE.test(f)) checkPkgDeps(root, f, lim.depWhitelist, out);
  }
  if (baseRef === undefined) S.add(out, "G6/missing-base-ref", "git-diff", 1, "Explicit base ref required");
  else if (baseRef !== null) out.push(...checkDiffBudget(root, baseRef, lim));
  return out;
}
