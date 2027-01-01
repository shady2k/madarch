import fs from "node:fs";
import { parseArgs } from "node:util";
import { buildDriftReport } from "./drift.ts";
import { formatDriftText, formatPullText, formatSyncText } from "./format.ts";
import { fetchLiveTokensSnapshot } from "./live.ts";
import { parsePullOutput } from "./pull-parser.ts";
import { assertSafeCanvasId } from "./security.ts";
import type { SyncPlan } from "./sync.ts";
import { applyTextEdits, planTokenSync } from "./sync.ts";
import type { DoopSnapshot } from "./types.ts";
import { assertCanvasId, loadManifest } from "./types.ts";

export const DEFAULT_TOKENS = "plugins/ui/theme-default/src/styles/tokens.css";
export const DEFAULT_MANIFEST = "design/doop-manifest.json";
export const DEFAULT_PLUGINS_DIR = "plugins/ui";

export const HELP_TEXT = `Usage:
  bun tools/doop-sync/run.ts drift (--snapshot <file.json> | --url <http-url> --canvas <id> [--pull <path>] [--timeout-ms <ms>]) [--tokens <path>] [--manifest <path>] [--plugins-dir <dir>] [--json]
  bun tools/doop-sync/run.ts sync-tokens (--snapshot <file.json> | --url <http-url> --canvas <id> [--timeout-ms <ms>]) [--tokens <path>] [--dry-run | --write] [--json]
  bun tools/doop-sync/run.ts fetch-tokens --url <http-url> --canvas <id> [--timeout-ms <ms>] [--json]
  bun tools/doop-sync/run.ts parse-pull --pull <path> [--canvas <id>] [--json]
  bun tools/doop-sync/run.ts screen-spec --snapshot <file.json> [--routes <file.json>] [--write]
  bun tools/doop-sync/run.ts sync-storybook --snapshot <file.json> [--manifest <path>] [--plugins-dir <dir>] [--dry-run] [--json]`;

export const DRIFT_OPTIONS = {
  snapshot: { type: "string" },
  url: { type: "string" },
  canvas: { type: "string" },
  pull: { type: "string" },
  "timeout-ms": { type: "string" },
  tokens: { type: "string" },
  manifest: { type: "string" },
  "plugins-dir": { type: "string" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;

export const SYNC_OPTIONS = {
  snapshot: { type: "string" },
  url: { type: "string" },
  canvas: { type: "string" },
  "timeout-ms": { type: "string" },
  tokens: { type: "string" },
  write: { type: "boolean" },
  "dry-run": { type: "boolean" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;

export const FETCH_OPTIONS = {
  url: { type: "string" },
  canvas: { type: "string" },
  "timeout-ms": { type: "string" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;

export const PULL_OPTIONS = {
  pull: { type: "string" },
  canvas: { type: "string" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;

export type Writer = (text: string) => void;
export type LiveCliDeps = { fetchImpl?: typeof fetch | undefined; token?: string | undefined };

export function requireString(value: string | undefined, flag: string): string {
  if (!value || value.trim().length === 0) throw new Error(`Missing required --${flag} <value>`);
  return value;
}

export function assertExclusiveSource(snapshot: string | undefined, url: string | undefined): void {
  if (snapshot && url) throw new Error("Cannot combine --snapshot with --url");
  if (!snapshot && !url) throw new Error("Provide either --snapshot <file.json> or --url <http-url> --canvas <id>");
}

function emitSyncResult(
  plan: SyncPlan,
  css: string,
  tokensPath: string,
  flags: { write: boolean; json: boolean },
  out: Writer,
): number {
  const hasMissingDark = plan.missingInCode.some((m) => m.reason === "missing_dark_override");
  const failed = plan.errors.length > 0 || hasMissingDark;
  const applied = flags.write && !failed && plan.edits.length > 0;
  if (applied) fs.writeFileSync(tokensPath, applyTextEdits(css, plan.edits), "utf8");
  out(flags.json ? JSON.stringify({ ...plan, applied }, null, 2) : formatSyncText(plan, flags.write));
  return failed ? 1 : 0;
}

export function executeDrift(
  snapshot: DoopSnapshot,
  opts: { tokens?: string | undefined; manifest?: string | undefined; pluginsDir?: string | undefined; json: boolean },
  out: Writer,
): number {
  const manifest = loadManifest(opts.manifest ?? DEFAULT_MANIFEST);
  assertCanvasId(snapshot, manifest.canvasId);
  const report = buildDriftReport(
    fs.readFileSync(opts.tokens ?? DEFAULT_TOKENS, "utf8"),
    snapshot,
    manifest,
    opts.pluginsDir ?? DEFAULT_PLUGINS_DIR,
  );
  out(opts.json ? JSON.stringify(report, null, 2) : formatDriftText(report));
  return report.hasDrift ? 1 : 0;
}

export function executeSync(
  snapshot: DoopSnapshot,
  opts: { tokens?: string | undefined; write: boolean; dryRun: boolean; json: boolean },
  out: Writer,
): number {
  if (opts.write && opts.dryRun) throw new Error("Cannot combine --write and --dry-run");
  assertCanvasId(snapshot, loadManifest(DEFAULT_MANIFEST).canvasId);
  const tokensPath = opts.tokens ?? DEFAULT_TOKENS;
  const css = fs.readFileSync(tokensPath, "utf8");
  return emitSyncResult(planTokenSync(css, snapshot), css, tokensPath, { write: opts.write, json: opts.json }, out);
}

export function runParsePull(args: readonly string[], out: Writer): number {
  const { values } = parseArgs({ args: [...args], options: PULL_OPTIONS, strict: true, allowPositionals: false });
  if (values.help) {
    out(HELP_TEXT);
    return 0;
  }
  const result = parsePullOutput(requireString(values.pull, "pull"));
  if (values.canvas !== undefined) {
    const expected = assertSafeCanvasId(values.canvas);
    if (result.canvasId !== null && result.canvasId !== expected) {
      throw new Error(`Pull canvasId "${result.canvasId}" does not match --canvas "${expected}"`);
    }
  }
  out(values.json ? JSON.stringify(result, null, 2) : formatPullText(result));
  return 0;
}

export async function loadLiveDriftSnapshot(
  url: string,
  canvas: string,
  timeoutMs: number,
  pullPath: string | undefined,
  deps: LiveCliDeps,
): Promise<DoopSnapshot> {
  const snapshot = await fetchLiveTokensSnapshot({
    baseUrl: url,
    canvasId: canvas,
    timeoutMs,
    fetchImpl: deps.fetchImpl,
    token: deps.token,
  });
  if (pullPath === undefined) return snapshot;
  const pulled = parsePullOutput(pullPath);
  if (pulled.canvasId !== null && pulled.canvasId !== snapshot.canvasId) {
    throw new Error(`Pull canvasId "${pulled.canvasId}" does not match --canvas "${snapshot.canvasId}"`);
  }
  return { ...snapshot, revision: pulled.revision, components: pulled.components };
}
