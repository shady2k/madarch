import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Violation } from "../gates/scan.ts";

const REPO_ROOT = process.cwd();

export function withTempDir(files: Record<string, string>, fn: (dir: string) => void): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-fix-"));
  try {
    fs.symlinkSync(path.join(REPO_ROOT, "node_modules"), path.join(dir, "node_modules"));
    for (const [rel, content] of Object.entries(files)) {
      const full = path.join(dir, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content, "utf8");
    }
    fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export function assertPass(violations: Violation[], label: string): void {
  if (violations.length > 0) {
    throw new Error(`Expected PASS for ${label}, got: ${JSON.stringify(violations)}`);
  }
}

export function assertRule(violations: Violation[], rule: string, filePart: string, label: string): void {
  const hit = violations.find((v) => v.rule === rule && v.file.includes(filePart) && v.line >= 1);
  if (!hit) {
    throw new Error(`Expected ${rule} in ${filePart} for ${label}, got: ${JSON.stringify(violations)}`);
  }
}

export function runBin(bin: string, args: string[], cwd: string): { status: number; out: string } {
  const exe = path.join(REPO_ROOT, "node_modules/.bin", bin);
  const res = spawnSync(exe, args, { cwd, encoding: "utf8" });
  return { status: res.status ?? 1, out: `${res.stdout}${res.stderr}` };
}

export function copyBase(files: Record<string, string>): Record<string, string> {
  const base: Record<string, string> = {};
  for (const rel of [
    "gates/limits.json",
    "tsconfig.json",
    "eslint.config.js",
    ".dependency-cruiser.cjs",
    "knip.json",
    ".github/workflows/check.yml",
  ]) {
    base[rel] = fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
  }
  return { ...base, ...files };
}
