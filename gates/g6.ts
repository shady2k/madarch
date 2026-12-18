import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { add, readJson, walkFiles, type Violation } from "./scan.ts";

interface Limits {
  fileMaxLines: number;
  testFileMaxLines: number;
  kernelMaxLines: number;
  pluginApiMaxLines: number;
  kernelFileLimits: Record<string, number>;
  pr1: { prodLines: number; totalLines: number; files: number };
  prNext: { prodLines: number; totalLines: number; files: number };
  depWhitelist: Record<string, string[]>;
}

const LINE_EXTS = new Set([".ts", ".js", ".cjs", ".mjs"]);

function countLines(filePath: string): number {
  const text = fs.readFileSync(filePath, "utf8");
  return text.length === 0 ? 0 : text.replace(/\n$/, "").split("\n").length;
}

function checkKernelFile(file: string, n: number, lim: Limits, out: Violation[]): void {
  const kMax = lim.kernelFileLimits[path.basename(file)];
  if (kMax === undefined) add(out, "G6/kernel-allowed-files", file, 1, `Unexpected: ${path.basename(file)}`);
  else if (n > kMax) add(out, "G6/kernel-file-lines", file, n, `${String(n)} > ${String(kMax)}`);
}

function checkSingleFile(root: string, file: string, lim: Limits, out: Violation[]): number {
  const n = countLines(path.join(root, file));
  const isTest = file.startsWith("tests/") || file.endsWith(".test.ts");
  if (isTest && file.startsWith("packages/kernel/")) add(out, "G6/no-test-in-kernel", file, 1, "Tests in kernel");
  const max = isTest ? lim.testFileMaxLines : lim.fileMaxLines;
  if (n > max) add(out, isTest ? "G6/test-file-lines" : "G6/file-lines", file, n, `${String(n)} > ${String(max)}`);
  if (file.startsWith("packages/kernel/src/")) checkKernelFile(file, n, lim, out);
  return n;
}

function checkSizes(root: string, lim: Limits, out: Violation[]): void {
  let kTot = 0;
  let apiTot = 0;
  for (const f of walkFiles(root, LINE_EXTS)) {
    const n = checkSingleFile(root, f, lim, out);
    if (f.startsWith("packages/kernel/src/")) kTot += n;
    if (f.startsWith("packages/plugin-api/src/")) apiTot += n;
  }
  if (kTot > lim.kernelMaxLines)
    add(out, "G6/kernel-total-lines", "packages/kernel", 1, `${String(kTot)} > ${String(lim.kernelMaxLines)}`);
  if (apiTot > lim.pluginApiMaxLines)
    add(
      out,
      "G6/plugin-api-total-lines",
      "packages/plugin-api",
      1,
      `${String(apiTot)} > ${String(lim.pluginApiMaxLines)}`,
    );
}

function allowedFor(file: string, wl: Record<string, string[]>): Set<string> {
  if (file === "package.json") return new Set(wl.rootDev ?? []);
  const dir = path.dirname(file);
  return new Set(wl[dir] ?? wl[`${path.dirname(dir)}/*`] ?? []);
}

function checkPkgDeps(root: string, file: string, wl: Record<string, string[]>, out: Violation[]): void {
  const pkg = readJson(path.join(root, file));
  const allowed = allowedFor(file, wl);
  const deps = Object.keys((pkg.dependencies ?? {}) as Record<string, string>);
  const devs = file === "package.json" ? Object.keys((pkg.devDependencies ?? {}) as Record<string, string>) : [];
  for (const dep of [...deps, ...devs]) {
    if (!dep.startsWith("@madarch/") && !allowed.has(dep)) add(out, "G6/dep-whitelist", file, 1, `Unlisted: ${dep}`);
  }
}

function isProdFile(file: string): boolean {
  return /^(packages|plugins|apps)\/.+\.ts$/.test(file) && !file.endsWith(".test.ts");
}

function parseNumstat(raw: string): { total: number; prod: number; files: number } {
  let total = 0;
  let prod = 0;
  let files = 0;
  for (const row of raw.trim().split("\n").filter(Boolean)) {
    const [a = "0", d = "0", file = ""] = row.split("\t");
    if (file === "bun.lock") continue;
    files += 1;
    const n = Number(a) + Number(d);
    if (Number.isNaN(n)) continue;
    total += n;
    if (isProdFile(file)) prod += n;
  }
  return { total, prod, files };
}

function checkDiffBudget(root: string, baseRef: string, lim: Limits): Violation[] {
  const { total, prod, files } = parseNumstat(
    execFileSync("git", ["-C", root, "diff", "--numstat", `${baseRef}..HEAD`], { encoding: "utf8" }),
  );
  const hasBase =
    execFileSync("git", ["-C", root, "ls-tree", "-r", "--name-only", baseRef], { encoding: "utf8" }).trim().length > 0;
  const b = hasBase ? lim.prNext : lim.pr1;
  const out: Violation[] = [];
  if (prod > b.prodLines) add(out, "G6/pr-prod-lines", "git-diff", 1, `${String(prod)} > ${String(b.prodLines)}`);
  if (total > b.totalLines) add(out, "G6/pr-diff-lines", "git-diff", 1, `${String(total)} > ${String(b.totalLines)}`);
  if (files > b.files) add(out, "G6/pr-diff-files", "git-diff", 1, `${String(files)} > ${String(b.files)}`);
  return out;
}

export function runG6(root: string, baseRef?: string): Violation[] {
  const lim = readJson(path.join(root, "gates/limits.json")) as unknown as Limits;
  const out: Violation[] = [];
  checkSizes(root, lim, out);
  for (const f of walkFiles(root, new Set([".json"]))) {
    if (path.basename(f) === "package.json") checkPkgDeps(root, f, lim.depWhitelist, out);
  }
  if (baseRef) out.push(...checkDiffBudget(root, baseRef, lim));
  return out;
}
