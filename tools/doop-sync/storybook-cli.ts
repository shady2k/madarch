import { parseArgs } from "node:util";
import type { Writer } from "./cli-commands.ts";
import { DEFAULT_MANIFEST, DEFAULT_PLUGINS_DIR, HELP_TEXT, requireString } from "./cli-commands.ts";
import { formatStorybookPlanText } from "./format.ts";
import { buildStorybookSyncPlan } from "./storybook.ts";
import { assertCanvasId, loadManifest, loadSnapshot } from "./types.ts";

const STORYBOOK_OPTIONS = {
  snapshot: { type: "string" },
  manifest: { type: "string" },
  "plugins-dir": { type: "string" },
  "dry-run": { type: "boolean" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;

export function runSyncStorybook(args: readonly string[], out: Writer): number {
  const { values: v } = parseArgs({
    args: [...args],
    options: STORYBOOK_OPTIONS,
    strict: true,
    allowPositionals: false,
  });
  if (v.help) {
    out(HELP_TEXT);
    return 0;
  }
  const snapshot = loadSnapshot(requireString(v.snapshot, "snapshot"), {
    requireTokens: false,
    requireComponents: true,
  });
  const manifest = loadManifest(v.manifest ?? DEFAULT_MANIFEST);
  assertCanvasId(snapshot, manifest.canvasId);
  const plan = buildStorybookSyncPlan(v["plugins-dir"] ?? DEFAULT_PLUGINS_DIR, manifest, snapshot);
  out(v.json ? JSON.stringify(plan, null, 2) : formatStorybookPlanText(plan));
  return plan.summary.missingInSnapshot > 0 || plan.summary.missingRevision > 0 ? 1 : 0;
}
