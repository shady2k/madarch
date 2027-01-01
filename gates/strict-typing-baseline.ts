import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Violation } from "./scan.ts";

export const BASELINE = "gates/strict-typing-baseline.txt";
export type Finding = Violation & { key: string };

function parseBaseline(text: string): string[] {
  const rows = text.split("\n").filter(Boolean);
  for (const row of rows) {
    if (!/^[^\t]+\tstrict-typing\/[a-z-]+\t[a-f0-9]{24}$/.test(row)) {
      throw new Error(`Invalid ${BASELINE} row: ${row}`);
    }
  }
  return rows;
}

function counts(rows: Iterable<string>): Map<string, number> {
  const result = new Map<string, number>();
  for (const row of rows) result.set(row, (result.get(row) ?? 0) + 1);
  return result;
}

function consume(remaining: Map<string, number>, key: string): boolean {
  const count = remaining.get(key);
  if (!count) return false;
  if (count === 1) remaining.delete(key);
  else remaining.set(key, count - 1);
  return true;
}

function baselineError(key: string, message: string): Violation {
  return { rule: "strict-typing/baseline", file: BASELINE, line: 1, message: `${message}: ${key}` };
}

export function ratchet(findings: readonly Finding[], baseline: string, previous?: string): Violation[] {
  const rows = parseBaseline(baseline);
  const remaining = counts(rows);
  const result: Violation[] = [];
  if (previous !== undefined) {
    const allowed = counts(parseBaseline(previous));
    for (const row of rows) {
      if (!consume(allowed, row)) result.push(baselineError(row, "Do not add or replace baseline entries"));
    }
  }
  for (const { key, ...finding } of findings) {
    if (!consume(remaining, key)) result.push(finding);
  }
  for (const key of remaining.keys()) result.push(baselineError(key, "Remove stale baseline entries"));
  return result;
}

export function readBaseline(root: string): string {
  const file = path.join(root, BASELINE);
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
}

export function previousBaseline(root: string, base: string | undefined): string | undefined {
  if (!base) return undefined;
  const run = (args: string[]): string => execFileSync("git", ["-C", root, ...args], { encoding: "utf8" });
  const commit = run(["rev-parse", "--verify", "--end-of-options", `${base}^{commit}`]).trim();
  const exists = run(["ls-tree", "--full-tree", commit, "--", BASELINE]);
  return exists ? run(["show", `${commit}:${BASELINE}`]) : undefined;
}
