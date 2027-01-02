import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import * as S from "./scan.ts";
import type { JsonObject, JsonValue, Violation } from "./scan.ts";

export const BOOTSTRAP_ROOT = "b19333dc2a3685f7c9b9024049ca50d2926dd192";
const SUPPRESS_RE = /(eslint-disable|@ts-(ignore|expect-error|nocheck|check)|knip-ignore|prettier-ignore)/i;
const CONTOUR: Array<[string, string]> = [
  [".github/workflows/check.yml", "G5/ci-weakened"],
  [".github/CODEOWNERS", "G5/trust-contour"],
  [".dependency-cruiser.cjs", "G5/rule-weakened"],
  ["tsconfig.json", "G5/rule-weakened"],
  ["knip.json", "G5/scope-excluded"],
];
export function checkSuppressions(root: string): Violation[] {
  const out: Violation[] = [];
  for (const file of S.walkFiles(root, S.CODE_EXTS)) {
    const text = fs.readFileSync(path.join(root, file), "utf8");
    const sc = ts.createScanner(ts.ScriptTarget.Latest, false, ts.LanguageVariant.Standard, text);
    for (let t = sc.scan(); t !== ts.SyntaxKind.EndOfFileToken; t = sc.scan()) {
      const cmt = t === ts.SyntaxKind.SingleLineCommentTrivia || t === ts.SyntaxKind.MultiLineCommentTrivia;
      if (cmt && SUPPRESS_RE.test(sc.getTokenText())) {
        S.add(out, "G5/no-suppression-comment", file, text.slice(0, sc.getTokenStart()).split("\n").length, "Suppress");
      }
    }
  }
  return out;
}
const same = (a: string, b: string): boolean =>
  fs.existsSync(a) && fs.existsSync(b) && fs.readFileSync(a, "utf8") === fs.readFileSync(b, "utf8");
const isObj = (v: JsonValue | undefined): v is JsonObject => typeof v === "object" && v !== null && !Array.isArray(v);
function compareEntry(key: string, bv: JsonValue | undefined, hv: JsonValue | undefined, out: Violation[]): void {
  if (typeof bv === "number") {
    if (typeof hv !== "number" || hv > bv) S.add(out, "G5/limit-raised", "gates/limits.json", 1, key);
  } else if (isObj(bv) && isObj(hv)) compareLimits(bv, hv, key, out);
  else if (JSON.stringify(bv) !== JSON.stringify(hv)) S.add(out, "G5/limit-raised", "gates/limits.json", 1, key);
}
function compareLimits(b: JsonObject, h: JsonObject, pfx: string, out: Violation[]): void {
  for (const [k, bv] of Object.entries(b)) compareEntry(pfx ? `${pfx}.${k}` : k, bv, h[k], out);
  for (const k of Object.keys(h))
    if (!Object.hasOwn(b, k)) S.add(out, "G5/limit-raised", "gates/limits.json", 1, pfx ? `${pfx}.${k}` : k);
}
function checkEslint(baseDir: string, headDir: string, out: Violation[]): void {
  const [be, he] = [path.join(baseDir, "eslint.config.js"), path.join(headDir, "eslint.config.js")];
  if (!fs.existsSync(be) || same(be, he)) return;
  const ig = (p: string): string => (fs.readFileSync(p, "utf8").match(/ignores\s*:\s*\[[^\]]*\]/g) ?? []).join("|");
  S.add(
    out,
    !fs.existsSync(he) || ig(be) !== ig(he) ? "G5/scope-excluded" : "G5/rule-weakened",
    "eslint.config.js",
    1,
    "mod",
  );
}
function checkRootPkg(baseDir: string, headDir: string, out: Violation[]): void {
  const [bp, hp] = [path.join(baseDir, "package.json"), path.join(headDir, "package.json")];
  if (!fs.existsSync(bp)) return;
  if (!fs.existsSync(hp)) {
    S.add(out, "G5/ci-weakened", "package.json", 1, "deleted");
    return;
  }
  const [bj, hj] = [S.readJson(bp), S.readJson(hp)];
  for (const k of ["scripts", "devDependencies", "workspaces"]) {
    if (JSON.stringify(bj[k]) !== JSON.stringify(hj[k])) S.add(out, "G5/ci-weakened", "package.json", 1, k);
  }
}
function trackedRule(f: string): string | null {
  if (f.startsWith(".github/workflows/")) return f === ".github/workflows/check.yml" ? null : "G5/ci-weakened";
  if (f.startsWith("gates/") && f !== "gates/limits.json") return "G5/trust-contour";
  if (f.startsWith("tests/") && !/\.test\.(ts|mts|cts)$/.test(f)) return "G5/fixture-weakened";
  return null;
}
function checkTrackedDirs(baseDir: string, headDir: string, out: Violation[]): void {
  const files = new Set([...S.walkFiles(baseDir), ...S.walkFiles(headDir)]);
  for (const f of [...files].sort()) {
    const rule = trackedRule(f);
    if (rule && !same(path.join(baseDir, f), path.join(headDir, f))) S.add(out, rule, f, 1, f);
  }
}
export function checkG5Integrity(baseDir: string, headDir: string, baseSha?: string): Violation[] {
  const out = checkSuppressions(headDir);
  if (!fs.existsSync(path.join(baseDir, "gates/g5.ts"))) {
    const rule = baseSha === BOOTSTRAP_ROOT ? "bootstrap/unattested-base" : "G5/untrusted-base";
    S.add(out, rule, "gates/g5.ts", 1, "Empty/unattested base; fail-closed");
    return out;
  }
  checkEslint(baseDir, headDir, out);
  checkRootPkg(baseDir, headDir, out);
  for (const [rel, rule] of CONTOUR) {
    if (fs.existsSync(path.join(baseDir, rel)) && !same(path.join(baseDir, rel), path.join(headDir, rel)))
      S.add(out, rule, rel, 1, rel);
  }
  checkTrackedDirs(baseDir, headDir, out);
  const hl = path.join(headDir, "gates/limits.json");
  if (!fs.existsSync(hl)) S.add(out, "G5/limit-raised", "gates/limits.json", 1, "deleted");
  else compareLimits(S.readJson(path.join(baseDir, "gates/limits.json")), S.readJson(hl), "", out);
  return out;
}
function runCli(): void {
  const args = process.argv.slice(2);
  const arg = (f: string): string | undefined => (args.includes(f) ? args[args.indexOf(f) + 1] : undefined);
  const baseSha = arg("--base-sha");
  const vs = checkG5Integrity(arg("--base") ?? "", arg("--head") ?? ".", baseSha);
  for (const v of vs) console.log(`[${v.rule}] ${v.file}:${String(v.line)} ${v.message}`);
  const okBoot = args.includes("--bootstrap-check") && baseSha === BOOTSTRAP_ROOT;
  if ((okBoot ? vs.filter((v) => v.rule !== "bootstrap/unattested-base") : vs).length > 0) process.exit(1);
}
if (process.argv[1]?.endsWith("g5.ts")) runCli();
