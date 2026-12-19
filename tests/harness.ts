import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Violation } from "../gates/scan.ts";

const ROOT = process.cwd();
const BASE =
  "gates/limits.json,tsconfig.json,eslint.config.js,.dependency-cruiser.cjs,knip.json,package.json,apps/madarch/package.json,packages/kernel/package.json,packages/plugin-api/package.json,.github/CODEOWNERS,.github/workflows/check.yml".split(
    ",",
  );
export function withTempDir(files: Record<string, string>, fn: (dir: string) => unknown): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-fix-"));
  try {
    fs.symlinkSync(path.join(ROOT, "node_modules"), path.join(dir, "node_modules"));
    for (const [rel, c] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), c, "utf8");
    }
    fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
export const assertPass = (vs: Violation[], lbl: string): boolean => {
  if (vs.length > 0) throw new Error(`PASS (${lbl}): ${JSON.stringify(vs)}`);
  return true;
};
export const assertRule = (vs: Violation[], rule: string, file: string, line: number, lbl: string): boolean => {
  if (!vs.some((v) => v.rule === rule && v.file === file && v.line === line)) {
    throw new Error(`${rule} ${file}:${String(line)} (${lbl}): ${JSON.stringify(vs)}`);
  }
  return true;
};
export function runBin(bin: string, args: string[], cwd: string): { status: number; stdout: string; stderr: string } {
  const r = spawnSync(path.join(ROOT, "node_modules/.bin", bin), args, { cwd, encoding: "utf8" });
  return { status: r.status ?? 1, stdout: r.stdout, stderr: r.stderr };
}
export function assertEslint(r: { status: number; stdout: string }, rel: string, rule: string, line: number): boolean {
  type M = { ruleId: string | null; line: number; fatal?: boolean };
  const rep = JSON.parse(r.stdout) as Array<{ filePath: string; messages: M[] }>;
  const hit = (m: M): boolean => !m.fatal && m.ruleId === rule && m.line === line;
  if (r.status === 0 || !rep.some((f) => f.filePath.endsWith(rel) && f.messages.some(hit))) {
    throw new Error(`ESLint ${rule} ${rel}:${String(line)}: ${r.stdout}`);
  }
  return true;
}
export function assertDepcruise(r: { stdout: string }, rule: string, from: string, to: string): boolean {
  type V = { rule: { name: string }; from: string; to: string };
  const rep = JSON.parse(r.stdout) as { summary: { error: number; violations: V[] } };
  const hit = (v: V): boolean => v.rule.name === rule && v.from === from && v.to === to;
  if (rep.summary.error <= 0 || !rep.summary.violations.some(hit)) throw new Error(`dc ${rule}: ${r.stdout}`);
  return true;
}
export function assertKnip(r: { status: number; stdout: string }, file: string, sym: string): boolean {
  const rep = JSON.parse(r.stdout) as { issues: Array<{ file: string; exports?: Array<{ name: string }> }> };
  const ok = rep.issues.some((i) => i.file === file && Boolean(i.exports?.some((e) => e.name === sym)));
  if (r.status === 0 || !ok) throw new Error(`knip ${sym} in ${file}: ${r.stdout}`);
  return true;
}
export function initGitBase(dir: string, headFiles: Record<string, string>): string {
  const git = (...a: string[]): string => execFileSync("git", ["-C", dir, ...a], { encoding: "utf8" }).trim();
  git("init", "-q");
  git("config", "user.email", "t@t");
  git("config", "user.name", "t");
  git("add", ".");
  git("commit", "-q", "-m", "b");
  const baseSha = git("rev-parse", "HEAD");
  for (const [rel, c] of Object.entries(headFiles)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), c, "utf8");
  }
  git("add", ".");
  git("commit", "-q", "-m", "h");
  return baseSha;
}
const readBase = (r: string): string => {
  const s = fs.readFileSync(path.join(ROOT, r), "utf8");
  return r.includes("/package.json") ? JSON.stringify({ ...(JSON.parse(s) as object), dependencies: undefined }) : s;
};
export const copyBase = (files: Record<string, string>): Record<string, string> => ({
  ...Object.fromEntries(BASE.map((rel) => [rel, readBase(rel)])),
  ...files,
});
