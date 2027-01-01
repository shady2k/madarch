import { parseArgs } from "node:util";
import type { LiveCliDeps, Writer } from "./cli-commands.ts";
import {
  DRIFT_OPTIONS,
  FETCH_OPTIONS,
  HELP_TEXT,
  SYNC_OPTIONS,
  assertExclusiveSource,
  executeDrift,
  executeSync,
  loadLiveDriftSnapshot,
  requireString,
  runParsePull,
} from "./cli-commands.ts";
import { fetchLiveTokensCss, fetchLiveTokensSnapshot, parseTimeoutMs, parseTokensCssToSnapshotTokens } from "./live.ts";
import { runScreenSpec } from "./screen-spec.ts";
import { assertSafeCanvasId } from "./security.ts";
import { runSyncStorybook } from "./storybook-cli.ts";
import { loadSnapshot } from "./types.ts";

export type { LiveCliDeps } from "./cli-commands.ts";

const printHelp = (out: Writer): number => {
  out(HELP_TEXT);
  return 0;
};
const isHelp = (cmd: string | undefined): cmd is undefined | "--help" | "-h" =>
  !cmd || cmd === "--help" || cmd === "-h";
const defaultOut: Writer = (text) => {
  console.log(text);
};
const defaultErr: Writer = (text) => {
  console.error(text);
};

async function runDriftAsync(args: readonly string[], out: Writer, deps: LiveCliDeps): Promise<number> {
  const { values: v } = parseArgs({ args: [...args], options: DRIFT_OPTIONS, strict: true, allowPositionals: false });
  if (v.help) return printHelp(out);
  assertExclusiveSource(v.snapshot, v.url);
  if (v.snapshot && v.pull) throw new Error("Cannot combine --snapshot with --pull");
  const snapshot = v.snapshot
    ? loadSnapshot(v.snapshot, { requireTokens: true, requireComponents: true })
    : await loadLiveDriftSnapshot(
        requireString(v.url, "url"),
        requireString(v.canvas, "canvas"),
        parseTimeoutMs(v["timeout-ms"]),
        v.pull,
        deps,
      );
  return executeDrift(
    snapshot,
    { tokens: v.tokens, manifest: v.manifest, pluginsDir: v["plugins-dir"], json: Boolean(v.json) },
    out,
  );
}

async function runSyncAsync(args: readonly string[], out: Writer, deps: LiveCliDeps): Promise<number> {
  const { values: v } = parseArgs({ args: [...args], options: SYNC_OPTIONS, strict: true, allowPositionals: false });
  if (v.help) return printHelp(out);
  assertExclusiveSource(v.snapshot, v.url);
  const snapshot = v.snapshot
    ? loadSnapshot(v.snapshot, { requireTokens: true, requireComponents: false })
    : await fetchLiveTokensSnapshot({
        baseUrl: requireString(v.url, "url"),
        canvasId: requireString(v.canvas, "canvas"),
        timeoutMs: parseTimeoutMs(v["timeout-ms"]),
        fetchImpl: deps.fetchImpl,
        token: deps.token,
      });
  return executeSync(
    snapshot,
    { tokens: v.tokens, write: Boolean(v.write), dryRun: Boolean(v["dry-run"]), json: Boolean(v.json) },
    out,
  );
}

async function runFetchTokens(args: readonly string[], out: Writer, deps: LiveCliDeps): Promise<number> {
  const { values: v } = parseArgs({ args: [...args], options: FETCH_OPTIONS, strict: true, allowPositionals: false });
  if (v.help) return printHelp(out);
  const canvasId = assertSafeCanvasId(requireString(v.canvas, "canvas"));
  const css = await fetchLiveTokensCss({
    baseUrl: requireString(v.url, "url"),
    canvasId,
    timeoutMs: parseTimeoutMs(v["timeout-ms"]),
    fetchImpl: deps.fetchImpl,
    token: deps.token,
  });
  const tokens = parseTokensCssToSnapshotTokens(css);
  out(v.json ? JSON.stringify({ canvasId, tokens }, null, 2) : css);
  return 0;
}

function runDriftSync(args: readonly string[], out: Writer): number {
  const { values: v } = parseArgs({ args: [...args], options: DRIFT_OPTIONS, strict: true, allowPositionals: false });
  if (v.help) return printHelp(out);
  if (v.url) throw new Error("Live --url mode requires async CLI execution (runCliAsync)");
  if (v.pull) throw new Error("Cannot combine --snapshot with --pull");
  const snapshot = loadSnapshot(requireString(v.snapshot, "snapshot"), {
    requireTokens: true,
    requireComponents: true,
  });
  return executeDrift(
    snapshot,
    { tokens: v.tokens, manifest: v.manifest, pluginsDir: v["plugins-dir"], json: Boolean(v.json) },
    out,
  );
}

function runSyncSync(args: readonly string[], out: Writer): number {
  const { values: v } = parseArgs({ args: [...args], options: SYNC_OPTIONS, strict: true, allowPositionals: false });
  if (v.help) return printHelp(out);
  if (v.url) throw new Error("Live --url mode requires async CLI execution (runCliAsync)");
  const snapshot = loadSnapshot(requireString(v.snapshot, "snapshot"), {
    requireTokens: true,
    requireComponents: false,
  });
  return executeSync(
    snapshot,
    { tokens: v.tokens, write: Boolean(v.write), dryRun: Boolean(v["dry-run"]), json: Boolean(v.json) },
    out,
  );
}

const SYNC_DISPATCH: Record<string, (args: readonly string[], out: Writer) => number> = {
  drift: runDriftSync,
  "sync-tokens": runSyncSync,
  "parse-pull": runParsePull,
  "screen-spec": runScreenSpec,
  "sync-storybook": runSyncStorybook,
  sync_storybook: runSyncStorybook,
  "fetch-tokens": () => {
    throw new Error("fetch-tokens requires async CLI execution (runCliAsync)");
  },
};

const ASYNC_DISPATCH: Record<string, (args: readonly string[], out: Writer, deps: LiveCliDeps) => Promise<number>> = {
  drift: runDriftAsync,
  "sync-tokens": runSyncAsync,
  "fetch-tokens": runFetchTokens,
  "parse-pull": (args, out) => Promise.resolve(runParsePull(args, out)),
  "screen-spec": (args, out) => Promise.resolve(runScreenSpec(args, out)),
  "sync-storybook": (args, out) => Promise.resolve(runSyncStorybook(args, out)),
  sync_storybook: (args, out) => Promise.resolve(runSyncStorybook(args, out)),
};

export function runCli(argv: readonly string[], out: Writer = defaultOut, err: Writer = defaultErr): number {
  try {
    const cmd = argv[0];
    if (isHelp(cmd)) return printHelp(out);
    const handler = SYNC_DISPATCH[cmd];
    if (!handler) throw new Error(`Unknown command: ${cmd}`);
    return handler(argv.slice(1), out);
  } catch (error) {
    err(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

export async function runCliAsync(
  argv: readonly string[],
  out: Writer = defaultOut,
  err: Writer = defaultErr,
  deps: LiveCliDeps = { token: process.env.DOOP_TOKEN },
): Promise<number> {
  try {
    const cmd = argv[0];
    if (isHelp(cmd)) return printHelp(out);
    const handler = ASYNC_DISPATCH[cmd];
    if (!handler) throw new Error(`Unknown command: ${cmd}`);
    return await handler(argv.slice(1), out, deps);
  } catch (error) {
    err(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

if (process.argv[1]?.endsWith("run.ts")) {
  void runCliAsync(process.argv.slice(2)).then((code) => {
    process.exit(code);
  });
}
