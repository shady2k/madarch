import fs from "node:fs";
import { parseArgs } from "node:util";
import type { DriftReport, TokenDriftItem } from "./drift.ts";
import { buildDriftReport } from "./drift.ts";
import type { SyncPlan } from "./sync.ts";
import { applyTextEdits, planTokenSync } from "./sync.ts";
import { assertCanvasId, loadManifest, loadSnapshot } from "./types.ts";

const DEFAULT_TOKENS = "plugins/ui/theme-default/src/styles/tokens.css";
const DEFAULT_MANIFEST = "design/doop-manifest.json";
const DEFAULT_PLUGINS_DIR = "plugins/ui";

const HELP_TEXT = `Usage:
  bun tools/doop-sync/run.ts drift --snapshot <file.json> [--tokens <path>] [--manifest <path>] [--plugins-dir <dir>] [--json]
  bun tools/doop-sync/run.ts sync-tokens --snapshot <file.json> [--tokens <path>] [--dry-run | --write] [--json]

Examples:
  bun tools/doop-sync/run.ts drift --snapshot snapshot.json --json
  bun tools/doop-sync/run.ts sync-tokens --snapshot snapshot.json
  bun tools/doop-sync/run.ts sync-tokens --snapshot snapshot.json --write`;

const DRIFT_OPTIONS = {
  snapshot: { type: "string" },
  tokens: { type: "string" },
  manifest: { type: "string" },
  "plugins-dir": { type: "string" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;

const SYNC_OPTIONS = {
  snapshot: { type: "string" },
  tokens: { type: "string" },
  write: { type: "boolean" },
  "dry-run": { type: "boolean" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;

function requireString(value: string | undefined, flag: string): string {
  if (!value || value.trim().length === 0) throw new Error(`Missing required --${flag} <file>`);
  return value;
}

const fmtItem = (item: TokenDriftItem): string => {
  const ctx = item.context ? ` (${item.context})` : "";
  const [doopVal, codeVal] = [item.doopValue ?? "", item.codeValue ?? ""];
  if (item.kind === "dark_block_mismatch")
    return `  [dark_block_mismatch] ${item.name}: media=${doopVal} selector=${codeVal}`;
  if (item.kind === "missing_in_code") return `  [missing_in_code] ${item.mode}${ctx} ${item.name}: doop=${doopVal}`;
  return `  [changed] ${item.mode}${ctx} ${item.name}: code=${codeVal} doop=${doopVal}`;
};

function formatDriftText(report: DriftReport): string {
  const { tokens: t, components: c } = report;
  const header = `Doop drift report (canvas ${report.canvasId}): ${report.hasDrift ? "DRIFT" : "OK"}`;
  const tokSum = `Tokens: matched=${String(t.matched)} changed=${String(t.changed.length)} missing_in_code=${String(t.missingInCode.length)} dark_block_mismatches=${String(t.darkBlockMismatches.length)} code_only=${String(t.codeOnly.length)}`;
  const cmpSum = `Components: synced=${String(c.synced.length)} draft=${String(c.draft.length)} legacy_v1=${String(c.legacyV1.length)} unlinked=${String(c.unlinked.length)} duplicate_bindings=${String(c.duplicateBindings.length)} unlinked_plugins=${String(c.unlinkedPlugins.length)}`;
  return [
    header,
    tokSum,
    ...t.changed.map(fmtItem),
    ...t.missingInCode.map(fmtItem),
    ...t.darkBlockMismatches.map(fmtItem),
    ...(t.codeOnly.length > 0 ? [`  [code_only] ${t.codeOnly.join(", ")}`] : []),
    cmpSum,
    ...(c.unlinkedPlugins.length > 0 ? [`  [unlinked_plugins] ${c.unlinkedPlugins.join(", ")}`] : []),
    ...c.duplicateBindings.map((item) => `  [duplicate_binding] ${item}`),
    ...c.missingPluginTargets.map((item) => `  [missing_plugin_target] ${item}`),
    ...c.missingInSnapshot.map((item) => `  [missing_in_snapshot] ${item}`),
    ...c.revisionMismatches.map(
      (m) =>
        `  [revision_mismatch] ${m.plugin} (${m.id}): approved=${m.approvedRevision} snapshot=${m.snapshotRevision}`,
    ),
  ].join("\n");
}

function formatSyncText(plan: SyncPlan, write: boolean): string {
  const label = write ? "WRITE" : "DRY-RUN";
  return [
    `Doop token sync (${label}): updates=${String(plan.edits.length)} errors=${String(plan.errors.length)} skipped_aliases=${String(plan.skippedAliases.length)} code_only=${String(plan.codeOnly.length)} missing_in_code=${String(plan.missingInCode.length)}`,
    ...plan.errors.map((e) => `  [error] ${e.mode} ${e.name}: ${e.reason}`),
    ...plan.edits.map((e) => `  [update] ${e.mode} ${e.name}: ${e.oldValue} -> ${e.newValue}`),
    ...plan.skippedAliases.map((item) => `  [skip_alias] ${item}`),
    ...plan.missingInCode.map(
      (item) => `  [${item.reason}] ${item.mode} (${item.context}) ${item.name}: ${item.value}`,
    ),
  ].join("\n");
}

function runDrift(args: readonly string[], out: (text: string) => void): number {
  const { values } = parseArgs({ args: [...args], options: DRIFT_OPTIONS, strict: true, allowPositionals: false });
  if (values.help) {
    out(HELP_TEXT);
    return 0;
  }
  const snapshotPath = requireString(values.snapshot, "snapshot");
  const manifest = loadManifest(values.manifest ?? DEFAULT_MANIFEST);
  const snapshot = loadSnapshot(snapshotPath, { requireTokens: true, requireComponents: true });
  assertCanvasId(snapshot, manifest.canvasId);
  const report = buildDriftReport(
    fs.readFileSync(values.tokens ?? DEFAULT_TOKENS, "utf8"),
    snapshot,
    manifest,
    values["plugins-dir"] ?? DEFAULT_PLUGINS_DIR,
  );
  out(values.json ? JSON.stringify(report, null, 2) : formatDriftText(report));
  return report.hasDrift ? 1 : 0;
}

function emitSyncResult(
  plan: SyncPlan,
  css: string,
  tokensPath: string,
  flags: { write: boolean; json: boolean },
  out: (text: string) => void,
): number {
  const hasMissingDark = plan.missingInCode.some((m) => m.reason === "missing_dark_override");
  const failed = plan.errors.length > 0 || hasMissingDark;
  const applied = flags.write && !failed && plan.edits.length > 0;
  if (applied) fs.writeFileSync(tokensPath, applyTextEdits(css, plan.edits), "utf8");
  out(flags.json ? JSON.stringify({ ...plan, applied }, null, 2) : formatSyncText(plan, flags.write));
  return failed ? 1 : 0;
}

function runSyncTokens(args: readonly string[], out: (text: string) => void): number {
  const { values } = parseArgs({ args: [...args], options: SYNC_OPTIONS, strict: true, allowPositionals: false });
  if (values.help) {
    out(HELP_TEXT);
    return 0;
  }
  const write = Boolean(values.write);
  if (write && values["dry-run"]) throw new Error("Cannot combine --write and --dry-run");
  const snapshot = loadSnapshot(requireString(values.snapshot, "snapshot"), {
    requireTokens: true,
    requireComponents: false,
  });
  assertCanvasId(snapshot, loadManifest(DEFAULT_MANIFEST).canvasId);
  const tokensPath = values.tokens ?? DEFAULT_TOKENS;
  const css = fs.readFileSync(tokensPath, "utf8");
  return emitSyncResult(planTokenSync(css, snapshot), css, tokensPath, { write, json: Boolean(values.json) }, out);
}

const defaultOut = (text: string): void => {
  console.log(text);
};
const defaultErr = (text: string): void => {
  console.error(text);
};

function dispatchCommand(argv: readonly string[], out: (text: string) => void): number {
  const command = argv[0];
  if (!command || command === "--help" || command === "-h") {
    out(HELP_TEXT);
    return 0;
  }
  if (command === "drift") return runDrift(argv.slice(1), out);
  if (command === "sync-tokens") return runSyncTokens(argv.slice(1), out);
  throw new Error(`Unknown command: ${command}`);
}

export function runCli(
  argv: readonly string[],
  out: (text: string) => void = defaultOut,
  err: (text: string) => void = defaultErr,
): number {
  try {
    return dispatchCommand(argv, out);
  } catch (error) {
    err(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

if (process.argv[1]?.endsWith("run.ts")) process.exit(runCli(process.argv.slice(2)));
