import { execFileSync } from "node:child_process";
import { runG1G2 } from "./g1-g2.ts";
import { runG3G4 } from "./g3-g4.ts";
import { checkSuppressions } from "./g5.ts";
import { runG6 } from "./g6.ts";
import type { Violation } from "./scan.ts";

function resolveBaseRef(root: string): string | undefined {
  for (const ref of ["origin/kernel-v2", "kernel-v2"]) {
    try {
      execFileSync("git", ["-C", root, "rev-parse", "--verify", ref], { stdio: "ignore" });
      return ref;
    } catch {
      continue;
    }
  }
  return undefined;
}

export function runAllGates(root: string, withGitDiff = true): Violation[] {
  const baseRef = withGitDiff ? resolveBaseRef(root) : undefined;
  return [...runG1G2(root), ...runG3G4(root), ...checkSuppressions(root), ...runG6(root, baseRef)];
}

if (process.argv[1]?.endsWith("run.ts")) {
  const violations = runAllGates(process.cwd(), true);
  for (const v of violations) {
    console.error(`[${v.rule}] ${v.file}:${String(v.line)} ${v.message}`);
  }
  if (violations.length > 0) process.exit(1);
  console.log("G1-G6 passed with 0 violations");
}
