import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { add, readJson, walkFiles, type Violation } from "./scan.ts";

const CODE_EXTS = new Set([".ts", ".js", ".cjs", ".mjs"]);
const SUPPRESS_RE = /(eslint-disable|@ts-(ignore|expect-error|nocheck|check)|knip-ignore|prettier-ignore)/i;

export function checkSuppressions(root: string): Violation[] {
  const out: Violation[] = [];
  for (const file of walkFiles(root, CODE_EXTS)) {
    const text = fs.readFileSync(path.join(root, file), "utf8");
    const sc = ts.createScanner(ts.ScriptTarget.Latest, false, ts.LanguageVariant.Standard, text);
    for (let t = sc.scan(); t !== ts.SyntaxKind.EndOfFileToken; t = sc.scan()) {
      const cmt = t === ts.SyntaxKind.SingleLineCommentTrivia || t === ts.SyntaxKind.MultiLineCommentTrivia;
      if (cmt && SUPPRESS_RE.test(sc.getTokenText())) {
        add(
          out,
          "G5/no-suppression-comment",
          file,
          text.slice(0, sc.getTokenStart()).split("\n").length,
          "Suppression forbidden",
        );
      }
    }
  }
  return out;
}

function isPlainObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function compareLimits(
  base: Record<string, unknown>,
  head: Record<string, unknown>,
  pfx: string,
  out: Violation[],
): void {
  for (const [k, bv] of Object.entries(base)) {
    const key = pfx ? `${pfx}.${k}` : k;
    const hv = head[k];
    if (typeof bv === "number" && (typeof hv !== "number" || hv > bv)) {
      add(out, "G5/limit-raised", "gates/limits.json", 1, `Limit raised: ${key}`);
    } else if (isPlainObj(bv)) {
      if (!isPlainObj(hv)) add(out, "G5/limit-raised", "gates/limits.json", 1, `Removed: ${key}`);
      else compareLimits(bv, hv, key, out);
    }
  }
}

function checkCiAndScope(baseDir: string, headDir: string, out: Violation[]): void {
  const ciRel = ".github/workflows/check.yml";
  const ciPath = path.join(headDir, ciRel);
  const ci = fs.existsSync(ciPath) ? fs.readFileSync(ciPath, "utf8") : "";
  const badCi =
    ["bun run check", "kernel-v2", "pull_request:", "push:"].some((s) => !ci.includes(s)) ||
    /^\s*(paths|paths-ignore):/m.test(ci);
  if (badCi) add(out, "G5/ci-weakened", ciRel, 1, "CI trigger/check weakened");
  const sig = (p: string): string =>
    (fs.readFileSync(p, "utf8").match(/ignores?\s*[:=]\s*\[[^\]]*\]/g) ?? []).join("|");
  for (const cfg of ["eslint.config.js", "knip.json"]) {
    const hp = path.join(headDir, cfg);
    if (!fs.existsSync(hp) || sig(path.join(baseDir, cfg)) !== sig(hp)) {
      add(out, "G5/scope-excluded", cfg, 1, `Scope weakened: ${cfg}`);
    }
  }
}

export function checkG5Integrity(baseDir: string, headDir: string): Violation[] {
  const out = checkSuppressions(headDir);
  if (!fs.existsSync(path.join(baseDir, "gates/g5.ts"))) {
    add(out, "bootstrap/unattested-base", "gates/g5.ts", 1, "Empty/unattested base; fail-closed");
    return out;
  }
  checkCiAndScope(baseDir, headDir, out);
  const hl = path.join(headDir, "gates/limits.json");
  if (!fs.existsSync(hl)) add(out, "G5/limit-raised", "gates/limits.json", 1, "limits.json deleted");
  else compareLimits(readJson(path.join(baseDir, "gates/limits.json")), readJson(hl), "", out);
  return out;
}

function runCli(): void {
  const args = process.argv.slice(2);
  const violations = checkG5Integrity(args[args.indexOf("--base") + 1] ?? "", args[args.indexOf("--head") + 1] ?? ".");
  for (const v of violations) console.log(`[${v.rule}] ${v.file}:${String(v.line)} ${v.message}`);
  const blocking = args.includes("--bootstrap-check")
    ? violations.filter((v) => v.rule !== "bootstrap/unattested-base")
    : violations;
  if (blocking.length > 0) process.exit(1);
}

if (process.argv[1]?.endsWith("g5.ts")) runCli();
