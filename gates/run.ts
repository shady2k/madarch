import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isWarning, TS_EXTS, walkFiles } from "./scan.ts";
import type { JsonObject, JsonValue, Violation } from "./scan.ts";

type GateFn = (root: string, base?: string) => Promise<Violation[]> | Violation[];
type GateResult = { name: string; violations: Violation[]; durationMs: number };

const GATE_SCRIPT = fileURLToPath(import.meta.url);
const GATE_TIMEOUT_MS = 300_000;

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
function strictTypingBase(root: string, explicit?: string): string | undefined {
  const base = explicit ?? process.env.MADARCH_BASE_SHA;
  if (base && !/^0+$/.test(base)) return base;
  const mergeBase = spawnSync("git", ["-C", root, "merge-base", "HEAD", "origin/main"], { encoding: "utf8" });
  return mergeBase.status === 0 ? mergeBase.stdout.trim() : undefined;
}

const GATES: Record<string, GateFn> = {
  runG1G2: async (root) => (await import("./g1-g2.ts")).runG1G2(root, true),
  checkFileIo: async (root) => (await import("./file-io-gate.ts")).checkFileIo(root, walkFiles(root, TS_EXTS)),
  checkAiBoundary: async (root) => (await import("./ai-policy.ts")).checkAiBoundary(root, walkFiles(root, TS_EXTS)),
  checkMermaidBoundary: async (root) =>
    (await import("./mermaid-boundary.ts")).checkMermaidBoundary(root, walkFiles(root, TS_EXTS)),
  checkArchifyNormalize: async (root) =>
    (await import("./archify-normalize.ts")).checkArchifyNormalize(root, walkFiles(root, TS_EXTS)),
  checkTokenBoundary: async (root) => (await import("./token-boundary.ts")).checkTokenBoundary(root),
  checkEntityRuntimeBoundary: async (root) =>
    (await import("./entity-runtime-boundary.ts")).checkEntityRuntimeBoundary(root),
  checkEntityTitleBody: async (root) => (await import("./entity-title-body.ts")).checkEntityTitleBody(root),
  checkEntityOwnerContracts: async (root) =>
    (await import("./entity-owner-contracts.ts")).checkEntityOwnerContracts(root),
  checkEntityDag: async (root) => (await import("./entity-dag.ts")).checkEntityDag(root),
  runG3G4: async (root) => (await import("./g3-g4.ts")).runG3G4(root),
  checkOwnerBoundary: async (root) => (await import("./owner-boundary.ts")).checkOwnerBoundary(root),
  checkSuppressions: async (root) => (await import("./g5.ts")).checkSuppressions(root),
  runUiArchitecture: async (root) => (await import("./ui-architecture.ts")).runUiArchitecture(root),
  runUiIcons: async (root) => (await import("./ui-icons.ts")).runUiIcons(root),
  runUiOwnership: async (root) => (await import("./ui-ownership.ts")).runUiOwnership(root),
  runUiImportBoundary: async (root) => (await import("./ui-import-boundary.ts")).runUiImportBoundary(root),
  runUiKitReuse: async (root) => (await import("./ui-kit-reuse.ts")).runUiKitReuse(root),
  runUiLocaleFormat: async (root) => (await import("./ui-locale-format.ts")).runUiLocaleFormat(root),
  runUiTypography: async (root) => (await import("./ui-typography.ts")).runUiTypography(root),
  checkUiLoadingPolicy: async (root) => (await import("./ui-loading-policy.ts")).checkUiLoadingPolicy(root),
  checkUiGraphLayer: async (root) => (await import("./ui-graph-layer.ts")).checkUiGraphLayer(root),
  runSdkBoundary: async (root) => (await import("./sdk-boundary.ts")).runSdkBoundary(root),
  runI18n: async (root) => (await import("./i18n.ts")).runI18n(root),
  runG6: async (root, base) => (await import("./g6.ts")).runG6(root, resolveBaseRef(root, base)),
  checkWorkspacePolicy: async (root) => (await import("./workspace-policy.ts")).checkWorkspacePolicy(root),
  checkOperationSchemaPolicy: async (root) =>
    (await import("./operation-schema-policy.ts")).checkOperationSchemaPolicy(root),
  checkStrictTyping: async (root, base) =>
    (await import("./strict-typing.ts")).checkStrictTyping(root, strictTypingBase(root, base)),
};

function readFlag(args: string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  if (index === -1) return undefined;
  return args[index + 1];
}

function isValidSeverity(value: JsonValue | undefined): boolean {
  return value === undefined || value === "error" || value === "warn";
}

function isViolation(value: JsonValue | undefined): value is Violation {
  if (typeof value !== "object" || value === null) return false;
  const v = value as JsonObject;
  const stringsOk = typeof v.rule === "string" && typeof v.file === "string" && typeof v.message === "string";
  return stringsOk && typeof v.line === "number" && isValidSeverity(v.severity);
}

function parseViolations(raw: string): Violation[] {
  const parsed = JSON.parse(raw) as JsonValue;
  if (!Array.isArray(parsed) || !parsed.every(isViolation)) {
    throw new Error("Invalid gate output payload");
  }
  return parsed;
}

function gateFailure(name: string, detail: string): Violation[] {
  return [{ rule: "gate/runner-error", file: "gates/run.ts", line: 1, message: `${name}: ${detail}` }];
}

function runGateSubprocess(root: string, name: string, base?: string): GateResult {
  const startedAt = Date.now();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-gate-"));
  const outFile = path.join(dir, "result.json");
  const args = [GATE_SCRIPT, "--gate", name, "--out", outFile];
  if (base) args.push("--base", base);
  try {
    const res = spawnSync(process.execPath, args, {
      cwd: root,
      encoding: "utf8",
      timeout: GATE_TIMEOUT_MS,
      maxBuffer: 16 * 1024 * 1024,
    });
    if (res.error)
      return { name, violations: gateFailure(name, res.error.message), durationMs: Date.now() - startedAt };
    if (res.status !== 0) {
      const reason = res.signal ? `signal ${res.signal}` : `exit ${String(res.status)}`;
      const tail = res.stderr.trim().slice(-400);
      return {
        name,
        violations: gateFailure(name, tail ? `${reason} (${tail})` : reason),
        durationMs: Date.now() - startedAt,
      };
    }
    const raw = fs.readFileSync(outFile, "utf8");
    return { name, violations: parseViolations(raw), durationMs: Date.now() - startedAt };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { name, violations: gateFailure(name, message), durationMs: Date.now() - startedAt };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function runGatesSequentially(root: string, base?: string): GateResult[] {
  const results: GateResult[] = [];
  for (const name of Object.keys(GATES)) {
    results.push(runGateSubprocess(root, name, base));
  }
  return results;
}

export const runAllGates = (root: string, base?: string): Promise<Violation[]> =>
  Promise.resolve(runGatesSequentially(root, base).flatMap((r) => r.violations));

function printSummary(results: GateResult[]): void {
  for (const r of results) {
    const warnCount = r.violations.filter(isWarning).length;
    const errCount = r.violations.length - warnCount;
    console.log(
      `[GATE] ${r.name}: ${String(errCount)} error(s), ${String(warnCount)} warning(s) (${String(r.durationMs)}ms)`,
    );
  }
}

async function runSingleGate(name: string, root: string, base?: string, outFile?: string): Promise<void> {
  const fn = GATES[name];
  if (!fn) throw new Error(`Unknown gate: ${name}`);
  const violations = await fn(root, base);
  const payload = JSON.stringify(violations);
  if (outFile) fs.writeFileSync(outFile, payload, "utf8");
  else console.log(payload);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const base = readFlag(args, "--base");
  const singleGate = readFlag(args, "--gate");
  if (singleGate) {
    await runSingleGate(singleGate, process.cwd(), base, readFlag(args, "--out"));
    return;
  }
  const results = runGatesSequentially(process.cwd(), base);
  printSummary(results);
  const vs = results.flatMap((r) => r.violations);
  const warnings = vs.filter(isWarning);
  const errors = vs.filter((v) => !isWarning(v));
  for (const w of warnings) console.warn(`[WARN] [${w.rule}] ${w.file}:${String(w.line)} ${w.message}`);
  for (const e of errors) console.error(`[${e.rule}] ${e.file}:${String(e.line)} ${e.message}`);
  if (errors.length > 0) process.exit(1);
  const note = warnings.length > 0 ? ` (${String(warnings.length)} warning(s))` : "";
  console.log(`G1-G6 passed with 0 errors${note}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === GATE_SCRIPT) {
  await main();
}
