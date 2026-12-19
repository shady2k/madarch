import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import * as S from "./scan.ts";
import type { Violation } from "./scan.ts";

type Budget = { prodLines: number; totalLines: number; files: number };
type Limits = {
  fileMaxLines: number;
  testFileMaxLines: number;
  kernelMaxLines: number;
  pluginApiMaxLines: number;
  kernelFileLimits: Record<string, number>;
  pr1: Budget;
  prNext: Budget;
  depWhitelist: Record<string, string[]>;
};
const TEST_RE = /\.test\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const PROD_RE = /^(packages|plugins|apps)\/.+\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const PROD_DIR_RE = /^(packages|plugins|apps)\//;
const DEP_FIELDS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"] as const;
const countLines = (p: string): number => {
  const t = fs.readFileSync(p, "utf8");
  return t.length === 0 ? 0 : t.replace(/\n$/, "").split("\n").length;
};
function checkKernelFile(file: string, n: number, lim: Limits, out: Violation[]): void {
  const kMax = path.dirname(file) === "packages/kernel/src" ? lim.kernelFileLimits[path.basename(file)] : undefined;
  if (kMax === undefined) S.add(out, "G6/kernel-allowed-files", file, 1, file);
  else if (n > kMax) S.add(out, "G6/kernel-file-lines", file, n, `${String(n)}>${String(kMax)}`);
}
function checkSingleFile(root: string, file: string, lim: Limits, out: Violation[]): number {
  const n = countLines(path.join(root, file));
  const isTest = file.startsWith("tests/") || TEST_RE.test(file);
  if (isTest && file.startsWith("packages/kernel/")) S.add(out, "G6/no-test-in-kernel", file, 1, "test");
  const max = isTest ? lim.testFileMaxLines : lim.fileMaxLines;
  if (n > max) S.add(out, isTest ? "G6/test-file-lines" : "G6/file-lines", file, n, `${String(n)}>${String(max)}`);
  if (file.startsWith("packages/kernel/")) checkKernelFile(file, n, lim, out);
  return n;
}
function checkSizes(root: string, lim: Limits, out: Violation[]): void {
  let [kTot, apiTot] = [0, 0];
  for (const f of S.walkFiles(root, S.CODE_EXTS)) {
    const n = checkSingleFile(root, f, lim, out);
    if (f.startsWith("packages/kernel/")) kTot += n;
    if (f.startsWith("packages/plugin-api/")) apiTot += n;
  }
  if (kTot > lim.kernelMaxLines) S.add(out, "G6/kernel-total-lines", "packages/kernel", 1, String(kTot));
  if (apiTot > lim.pluginApiMaxLines) S.add(out, "G6/plugin-api-total-lines", "packages/plugin-api", 1, String(apiTot));
}
function checkProductFormats(root: string, out: Violation[]): void {
  for (const f of S.walkFiles(root)) {
    if (!PROD_DIR_RE.test(f)) continue;
    if (path.basename(f) === "package.json" || S.STRICT_EXTS.has(path.extname(f))) continue;
    S.add(out, "G6/unsupported-format", f, 1, path.extname(f) || path.basename(f));
  }
}
function allowedFor(file: string, field: string, wl: Record<string, string[]>): Set<string> {
  if (file === "package.json") return field === "devDependencies" ? new Set(wl.rootDev ?? []) : new Set();
  if (field !== "dependencies") return new Set();
  const dir = path.dirname(file);
  return new Set(wl[dir] ?? wl[`${path.dirname(dir)}/*`] ?? []);
}
function checkPkgDeps(root: string, file: string, wl: Record<string, string[]>, out: Violation[]): void {
  const pkg = S.readJson(path.join(root, file));
  for (const field of DEP_FIELDS) {
    const allowed = allowedFor(file, field, wl);
    for (const dep of Object.keys((pkg[field] ?? {}) as Record<string, string>)) {
      const okInt = file !== "package.json" && field === "dependencies" && dep.startsWith("@madarch/");
      if (!okInt && !allowed.has(dep)) S.add(out, "G6/dep-whitelist", file, 1, `${field}:${dep}`);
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
  if (prod > b.prodLines) S.add(out, "G6/pr-prod-lines", "git-diff", 1, String(prod));
  if (total > b.totalLines) S.add(out, "G6/pr-diff-lines", "git-diff", 1, String(total));
  if (files > b.files) S.add(out, "G6/pr-diff-files", "git-diff", 1, String(files));
  return out;
}
export function runG6(root: string, baseRef?: string | null): Violation[] {
  const lim = S.readJson(path.join(root, "gates/limits.json")) as unknown as Limits;
  const out: Violation[] = [];
  checkSizes(root, lim, out);
  checkProductFormats(root, out);
  for (const f of S.walkFiles(root, new Set([".json"]))) {
    if (path.basename(f) === "package.json") checkPkgDeps(root, f, lim.depWhitelist, out);
  }
  if (baseRef === undefined) S.add(out, "G6/missing-base-ref", "git-diff", 1, "Explicit base ref required");
  else if (baseRef !== null) out.push(...checkDiffBudget(root, baseRef, lim));
  return out;
}
