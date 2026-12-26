import { execFileSync } from "node:child_process";
import { checkAiBoundary } from "./ai-policy.ts";
import { checkEntityDag } from "./entity-dag.ts";
import { checkEntityOwnerContracts } from "./entity-owner-contracts.ts";
import { checkEntityRuntimeBoundary } from "./entity-runtime-boundary.ts";
import { checkFileIo } from "./file-io-gate.ts";
import { checkOwnerBoundary } from "./owner-boundary.ts";
import { runG1G2 } from "./g1-g2.ts";
import { runG3G4 } from "./g3-g4.ts";
import { checkTokenBoundary } from "./token-boundary.ts";
import { checkSuppressions } from "./g5.ts";
import { runG6 } from "./g6.ts";
import { checkMermaidBoundary } from "./mermaid-boundary.ts";
import { runI18n } from "./i18n.ts";
import { runUiOwnership } from "./ui-ownership.ts";
import { runUiArchitecture } from "./ui-architecture.ts";
import { runUiImportBoundary } from "./ui-import-boundary.ts";
import { runSdkBoundary } from "./sdk-boundary.ts";
import { runUiKitReuse } from "./ui-kit-reuse.ts";
import { runUiLocaleFormat } from "./ui-locale-format.ts";
import { runUiTypography } from "./ui-typography.ts";
import { isWarning, TS_EXTS, walkFiles } from "./scan.ts";
import { checkWorkspacePolicy } from "./workspace-policy.ts";
import { checkOperationSchemaPolicy } from "./operation-schema-policy.ts";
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
export const runAllGates = async (root: string, base?: string): Promise<Violation[]> => [
  ...runG1G2(root, true),
  ...checkFileIo(root, walkFiles(root, TS_EXTS)),
  ...checkAiBoundary(root, walkFiles(root, TS_EXTS)),
  ...checkMermaidBoundary(root, walkFiles(root, TS_EXTS)),
  ...checkTokenBoundary(root),
  ...checkEntityRuntimeBoundary(root),
  ...checkEntityOwnerContracts(root),
  ...checkEntityDag(root),
  ...runG3G4(root),
  ...checkOwnerBoundary(root),
  ...checkSuppressions(root),
  ...runUiArchitecture(root),
  ...(await runUiOwnership(root)),
  ...runUiImportBoundary(root),
  ...runUiKitReuse(root),
  ...runUiLocaleFormat(root),
  ...runUiTypography(root),
  ...runSdkBoundary(root),
  ...runI18n(root),
  ...runG6(root, resolveBaseRef(root, base)),
  ...checkWorkspacePolicy(root),
  ...checkOperationSchemaPolicy(root),
];
if (process.argv[1]?.endsWith("run.ts")) {
  const a = process.argv.slice(2);
  const vs = await runAllGates(process.cwd(), a.includes("--base") ? a[a.indexOf("--base") + 1] : undefined);
  const warnings = vs.filter(isWarning);
  const errors = vs.filter((v) => !isWarning(v));
  for (const w of warnings) console.warn(`[WARN] [${w.rule}] ${w.file}:${String(w.line)} ${w.message}`);
  for (const e of errors) console.error(`[${e.rule}] ${e.file}:${String(e.line)} ${e.message}`);
  if (errors.length > 0) process.exit(1);
  const note = warnings.length > 0 ? ` (${String(warnings.length)} warning(s))` : "";
  console.log(`G1-G6 passed with 0 errors${note}`);
}
