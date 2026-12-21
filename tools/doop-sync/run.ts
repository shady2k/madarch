import fs from "node:fs";
import type { DriftReport, TokenDriftItem } from "./drift.ts";
import { buildDriftReport } from "./drift.ts";
import type { SyncPlan } from "./sync.ts";
import { applyTextEdits, planTokenSync } from "./sync.ts";
import { loadManifest, loadSnapshot } from "./types.ts";

const DEFAULT_TOKENS = "plugins/ui/theme-default/src/styles/tokens.css";
const DEFAULT_MANIFEST = "design/doop-manifest.json";
const DEFAULT_PLUGINS_DIR = "plugins/ui";
const VALUE_FLAGS = new Set(["--snapshot", "--tokens", "--manifest", "--plugins-dir"]);
const BOOL_FLAGS = new Set(["--json", "--write", "--dry-run", "--help"]);

const HELP_TEXT = `Usage:
  bun tools/doop-sync/run.ts drift --snapshot <file.json> [--tokens <path>] [--manifest <path>] [--plugins-dir <dir>] [--json]
  bun tools/doop-sync/run.ts sync-tokens --snapshot <file.json> [--tokens <path>] [--dry-run | --write] [--json]

Examples:
  bun tools/doop-sync/run.ts drift --snapshot snapshot.json --json
  bun tools/doop-sync/run.ts sync-tokens --snapshot snapshot.json
  bun tools/doop-sync/run.ts sync-tokens --snapshot snapshot.json --write`;

type ParsedArgs = { command: string; flags: Map<string, string | true> };

function parseArgs(argv: readonly string[]): ParsedArgs {
  const command = argv[0] ?? "--help";
  const flags = new Map<string, string | true>();
  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    if (VALUE_FLAGS.has(arg)) {
      const value = argv[i + 1];
      if (!value || value.startsWith("--")) throw new Error(`Missing value for ${arg}`);
      flags.set(arg, value);
      i += 1;
    } else if (BOOL_FLAGS.has(arg)) {
      flags.set(arg, true);
    } else {
      throw new Error(`Unknown flag: ${arg}`);
    }
  }
  return { command, flags };
}

function getStringFlag(flags: ReadonlyMap<string, string | true>, key: string, fallback: string): string {
  const val = flags.get(key);
  return typeof val === "string" ? val : fallback;
}

const fmtItem = (item: TokenDriftItem): string => {
  if (item.kind === "dark_block_mismatch") {
    return `  [dark_block_mismatch] ${item.name}: media=${item.doopValue ?? ""} selector=${item.codeValue ?? ""}`;
  }
  if (item.kind === "missing_in_code")
    return `  [missing_in_code] ${item.mode} ${item.name}: doop=${item.doopValue ?? ""}`;
  return `  [changed] ${item.mode} ${item.name}: code=${item.codeValue ?? ""} doop=${item.doopValue ?? ""}`;
};

function formatDriftText(report: DriftReport): string {
  const { tokens: t, components: c } = report;
  const header = `Doop drift report (canvas ${report.canvasId}): ${report.hasDrift ? "DRIFT" : "OK"}`;
  const tokSum = `Tokens: matched=${String(t.matched)} changed=${String(t.changed.length)} missing_in_code=${String(t.missingInCode.length)} dark_block_mismatches=${String(t.darkBlockMismatches.length)} code_only=${String(t.codeOnly.length)}`;
  const cmpSum = `Components: synced=${String(c.synced.length)} draft=${String(c.draft.length)} legacy_v1=${String(c.legacyV1.length)} unlinked=${String(c.unlinked.length)} unlinked_plugins=${String(c.unlinkedPlugins.length)}`;
  return [
    header,
    tokSum,
    ...t.changed.map(fmtItem),
    ...t.missingInCode.map(fmtItem),
    ...t.darkBlockMismatches.map(fmtItem),
    ...(t.codeOnly.length > 0 ? [`  [code_only] ${t.codeOnly.join(", ")}`] : []),
    cmpSum,
    ...(c.unlinkedPlugins.length > 0 ? [`  [unlinked_plugins] ${c.unlinkedPlugins.join(", ")}`] : []),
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
    `Doop token sync (${label}): updates=${String(plan.edits.length)} skipped_aliases=${String(plan.skippedAliases.length)} code_only=${String(plan.codeOnly.length)} missing_in_code=${String(plan.missingInCode.length)}`,
    ...plan.edits.map((e) => `  [update] ${e.mode} ${e.name}: ${e.oldValue} -> ${e.newValue}`),
    ...plan.skippedAliases.map((item) => `  [skip_alias] ${item}`),
    ...plan.missingInCode.map((item) => `  [missing_in_code] ${item.mode} ${item.name}: ${item.value}`),
  ].join("\n");
}

function runDrift(flags: ReadonlyMap<string, string | true>, out: (text: string) => void): number {
  const snapshotPath = flags.get("--snapshot");
  if (typeof snapshotPath !== "string") throw new Error("Missing required --snapshot <file.json>");
  const report = buildDriftReport(
    fs.readFileSync(getStringFlag(flags, "--tokens", DEFAULT_TOKENS), "utf8"),
    loadSnapshot(snapshotPath),
    loadManifest(getStringFlag(flags, "--manifest", DEFAULT_MANIFEST)),
    getStringFlag(flags, "--plugins-dir", DEFAULT_PLUGINS_DIR),
  );
  out(flags.has("--json") ? JSON.stringify(report, null, 2) : formatDriftText(report));
  return report.hasDrift ? 1 : 0;
}

function runSyncTokens(flags: ReadonlyMap<string, string | true>, out: (text: string) => void): number {
  const snapshotPath = flags.get("--snapshot");
  if (typeof snapshotPath !== "string") throw new Error("Missing required --snapshot <file.json>");
  const write = flags.has("--write");
  if (write && flags.has("--dry-run")) throw new Error("Cannot combine --write and --dry-run");
  const tokensPath = getStringFlag(flags, "--tokens", DEFAULT_TOKENS);
  const css = fs.readFileSync(tokensPath, "utf8");
  const plan = planTokenSync(css, loadSnapshot(snapshotPath));
  const applied = write && plan.edits.length > 0;
  if (applied) fs.writeFileSync(tokensPath, applyTextEdits(css, plan.edits), "utf8");
  out(flags.has("--json") ? JSON.stringify({ ...plan, applied }, null, 2) : formatSyncText(plan, write));
  return 0;
}

const defaultOut = (text: string): void => {
  console.log(text);
};
const defaultErr = (text: string): void => {
  console.error(text);
};
const isHelp = (parsed: ParsedArgs): boolean =>
  parsed.command === "--help" || parsed.command === "-h" || parsed.flags.has("--help");

export function runCli(
  argv: readonly string[],
  out: (text: string) => void = defaultOut,
  err: (text: string) => void = defaultErr,
): number {
  try {
    const parsed = parseArgs(argv);
    if (isHelp(parsed)) {
      out(HELP_TEXT);
      return 0;
    }
    if (parsed.command === "drift") return runDrift(parsed.flags, out);
    if (parsed.command === "sync-tokens") return runSyncTokens(parsed.flags, out);
    throw new Error(`Unknown command: ${parsed.command}`);
  } catch (error) {
    err(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

if (process.argv[1]?.endsWith("run.ts")) process.exit(runCli(process.argv.slice(2)));
