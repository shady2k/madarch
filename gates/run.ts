import { execFileSync } from "node:child_process";
import { runG1G2 } from "./g1-g2.ts";
import { runG3G4 } from "./g3-g4.ts";
import { checkSuppressions } from "./g5.ts";
import { runG6 } from "./g6.ts";
import type { Violation } from "./scan.ts";

function resolveBaseRef(root: string, explicit?: string): string | undefined {
  for (const ref of [explicit, process.env.MADARCH_BASE_SHA, "origin/kernel-v2", "kernel-v2"]) {
    if (!ref || /^0+$/.test(ref)) continue;
    try {
      execFileSync("git", ["-C", root, "rev-parse", "--verify", ref], { stdio: "ignore" });
      return ref;
    } catch {
      continue;
    }
  }
  return undefined;
}
export const runAllGates = (root: string, base?: string): Violation[] => [
  ...runG1G2(root),
  ...runG3G4(root),
  ...checkSuppressions(root),
  ...runG6(root, resolveBaseRef(root, base)),
];
if (process.argv[1]?.endsWith("run.ts")) {
  const a = process.argv.slice(2);
  const vs = runAllGates(process.cwd(), a.includes("--base") ? a[a.indexOf("--base") + 1] : undefined);
  for (const v of vs) console.error(`[${v.rule}] ${v.file}:${String(v.line)} ${v.message}`);
  if (vs.length > 0) process.exit(1);
  console.log("G1-G6 passed with 0 violations");
}
