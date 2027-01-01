import { z } from "zod";
import { graphValue } from "../packages/contracts/graph/src/index.ts";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Violation } from "../gates/scan.ts";

type BinResult = { status: number; stdout: string; stderr: string };
export type FixtureCounts = { pairs: number; guards: number };

const ROOT = process.cwd();
const BASE =
  "gates/limits.json,gates/storage-owners.json,gates/storage-dependencies.cjs,tsconfig.json,eslint.config.js,.dependency-cruiser.cjs,knip.json,package.json,apps/madarch/package.json,packages/kernel/package.json,packages/plugin-api/package.json,.github/CODEOWNERS,.github/workflows/check.yml".split(
    ",",
  );
function linkNodeModules(dir: string, files: Record<string, string>): void {
  const hasNm = Object.keys(files).some((k) => k.startsWith("node_modules/"));
  if (!hasNm) {
    fs.symlinkSync(path.join(ROOT, "node_modules"), path.join(dir, "node_modules"));
    return;
  }
  const dst = path.join(dir, "node_modules");
  fs.mkdirSync(dst, { recursive: true });
  const skip = new Set(
    Object.keys(files)
      .filter((k) => k.startsWith("node_modules/"))
      .map((k) => k.split("/")[1]),
  );
  for (const name of fs.readdirSync(path.join(ROOT, "node_modules"))) {
    if (!skip.has(name)) fs.symlinkSync(path.join(ROOT, "node_modules", name), path.join(dst, name));
  }
}
export function withTempDir(files: Record<string, string>, fn: (dir: string) => void): boolean {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-fix-"));
  try {
    linkNodeModules(dir, files);
    for (const [rel, c] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), c, "utf8");
    }
    fn(dir);
    return true;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
export function runPair(pass: () => void, fail: () => void): number {
  pass();
  fail();
  return 1;
}
export const assertPass = (vs: Violation[], lbl: string): boolean => {
  if (vs.length > 0) throw new Error(`PASS (${lbl}): ${JSON.stringify(vs)}`);
  return true;
};
export const assertRule = (vs: Violation[], rule: string, file: string, line: number, lbl: string): boolean => {
  if (!vs.some((v) => v.severity !== "warn" && v.rule === rule && v.file === file && v.line === line)) {
    throw new Error(`${rule} ${file}:${String(line)} (${lbl}): ${JSON.stringify(vs)}`);
  }
  return true;
};
export const assertWarn = (vs: Violation[], rule: string, file: string, line: number, lbl: string): boolean => {
  const hit = vs.some((v) => v.severity === "warn" && v.rule === rule && v.file === file && v.line === line);
  const hasErr = vs.some((v) => v.severity !== "warn");
  if (!hit || hasErr) throw new Error(`WARN ${rule} ${file}:${String(line)} (${lbl}): ${JSON.stringify(vs)}`);
  return true;
};
export function runBin(bin: string, args: string[], cwd: string): BinResult {
  const cmd = path.isAbsolute(bin) ? bin : path.join(ROOT, "node_modules/.bin", bin);
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8" });
  if (r.error) throw new Error(`${bin} spawn failed: ${r.error.message}`);
  if (r.signal !== null || r.status === null) {
    throw new Error(`${bin} exited abnormally (${String(r.signal)}/${String(r.status)}): ${r.stderr}`);
  }
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}
export function assertBinPass(r: BinResult, lbl: string): boolean {
  if (r.status !== 0) throw new Error(`${lbl}: ${r.stdout}${r.stderr}`);
  return true;
}
export function assertEslint(r: BinResult, rel: string, rule: string, line: number): boolean {
  type M = { ruleId: string | null; line: number; fatal?: boolean };
  const rep = JSON.parse(r.stdout) as Array<{ filePath: string; messages: M[] }>;
  const hasFatal = rep.some((f) => f.messages.some((m) => Boolean(m.fatal)));
  const hit = (m: M): boolean => !m.fatal && m.ruleId === rule && m.line === line;
  if (r.status !== 1 || hasFatal || !rep.some((f) => f.filePath.endsWith(rel) && f.messages.some(hit))) {
    throw new Error(`ESLint ${rule} ${rel}:${String(line)}: ${r.stdout}`);
  }
  return true;
}
export function assertDepcruisePass(r: BinResult, lbl: string): boolean {
  const rep = z
    .object({ summary: z.object({ error: z.number(), violations: graphValue.array() }) })
    .parse(JSON.parse(r.stdout));
  if (r.status !== 0 || rep.summary.error !== 0 || rep.summary.violations.length !== 0) {
    throw new Error(`${lbl}: ${r.stdout}${r.stderr}`);
  }
  return true;
}
export function assertDepcruise(r: BinResult, rule: string, from: string, to: string): boolean {
  type V = { rule: { name: string }; from: string; to: string };
  const rep = JSON.parse(r.stdout) as { summary: { error: number; violations: V[] } };
  const hit = (v: V): boolean => v.rule.name === rule && v.from === from && v.to === to;
  if (r.status !== 0 || rep.summary.error <= 0 || !rep.summary.violations.some(hit)) {
    throw new Error(`dc ${rule}: ${r.stdout}`);
  }
  return true;
}
export function assertKnip(r: BinResult, file: string, sym: string): boolean {
  const rep = JSON.parse(r.stdout) as { issues: Array<{ file: string; exports?: Array<{ name: string }> }> };
  const ok = rep.issues.some((i) => i.file === file && Boolean(i.exports?.some((e) => e.name === sym)));
  if (r.status !== 1 || !ok) throw new Error(`knip ${sym} in ${file}: ${r.stdout}`);
  return true;
}
export function assertKnipFile(r: BinResult, file: string): boolean {
  const rep = JSON.parse(r.stdout) as { files?: string[] };
  if (r.status !== 1 || !rep.files?.includes(file)) throw new Error(`knip file ${file}: ${r.stdout}`);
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
