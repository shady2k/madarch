import fs from "node:fs";
import { normalizeRevision } from "./revisions.ts";
import { scanPluginDir } from "./storybook-scan.ts";
import type { ComponentStatus, DoopManifest, DoopSnapshot, ManifestComponent } from "./types.ts";

export type StorybookPlanAction =
  | "skip_non_component"
  | "needs_stories"
  | "ready_to_link"
  | "ready_to_sync"
  | "revision_changed"
  | "in_sync";

export type StorybookComponentPlan = {
  plugin: string;
  sourcePath: string;
  packageName: string | null;
  slot: string | null;
  componentIds: string[];
  storyFiles: string[];
  doopComponentId: string | null;
  approvedRevision: string | null;
  snapshotRevision: string | null;
  status: ComponentStatus | "unlisted";
  action: StorybookPlanAction;
};

export type StorybookPlanSummary = {
  total: number;
  withStories: number;
  needsStories: number;
  readyToLink: number;
  readyToSync: number;
  revisionChanged: number;
  inSync: number;
  skipped: number;
};

export type StorybookSyncPlan = {
  mode: "dry-run";
  writeAllowed: false;
  canvasId: string;
  snapshotRevision: string | null;
  summary: StorybookPlanSummary;
  components: StorybookComponentPlan[];
};

function resolveLinkedAction(entry: ManifestComponent, snapshotRevision: string | null): StorybookPlanAction {
  const approved = normalizeRevision(entry.approvedRevision);
  if (approved !== null && snapshotRevision !== null && approved !== snapshotRevision) return "revision_changed";
  if (entry.status === "synced" && snapshotRevision !== null && approved === snapshotRevision) return "in_sync";
  return "ready_to_sync";
}

function resolveAction(
  slot: string | null,
  storyFiles: readonly string[],
  entry: ManifestComponent | undefined,
  snapshotRevision: string | null,
): StorybookPlanAction {
  if (slot === "theme") return "skip_non_component";
  if (storyFiles.length === 0) return "needs_stories";
  if (!entry || entry.doopComponentId === null) return "ready_to_link";
  return resolveLinkedAction(entry, snapshotRevision);
}

function snapshotRevFor(
  doopComponentId: string | null,
  snapshotRevs: ReadonlyMap<string, string | null>,
): string | null {
  return doopComponentId === null ? null : (snapshotRevs.get(doopComponentId) ?? null);
}

function planSinglePlugin(
  plugin: string,
  pluginsDir: string,
  entry: ManifestComponent | undefined,
  snapshotRevs: ReadonlyMap<string, string | null>,
): StorybookComponentPlan {
  const meta = scanPluginDir(pluginsDir, plugin);
  const binding = entry ?? {
    sourcePath: `plugins/ui/${plugin}`,
    doopComponentId: null,
    approvedRevision: null,
    status: "unlisted" as const,
  };
  const snapshotRevision = snapshotRevFor(binding.doopComponentId, snapshotRevs);
  return {
    plugin,
    sourcePath: binding.sourcePath,
    ...meta,
    doopComponentId: binding.doopComponentId,
    approvedRevision: normalizeRevision(binding.approvedRevision),
    snapshotRevision,
    status: binding.status,
    action: resolveAction(meta.slot, meta.storyFiles, entry, snapshotRevision),
  };
}

function summarizePlans(components: readonly StorybookComponentPlan[]): StorybookPlanSummary {
  const count = (action: StorybookPlanAction): number => components.filter((c) => c.action === action).length;
  return {
    total: components.length,
    withStories: components.filter((c) => c.storyFiles.length > 0).length,
    needsStories: count("needs_stories"),
    readyToLink: count("ready_to_link"),
    readyToSync: count("ready_to_sync"),
    revisionChanged: count("revision_changed"),
    inSync: count("in_sync"),
    skipped: count("skip_non_component"),
  };
}

export function buildStorybookSyncPlan(
  pluginsDir: string,
  manifest: DoopManifest,
  snapshot: DoopSnapshot,
): StorybookSyncPlan {
  const diskDirs = fs.existsSync(pluginsDir)
    ? fs
        .readdirSync(pluginsDir, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name)
    : [];
  const manifestMap = new Map(manifest.components.map((entry) => [entry.plugin, entry]));
  const snapshotRevs = new Map(snapshot.components.map((comp) => [comp.id, normalizeRevision(comp.revision)]));
  const pluginNames = [...new Set([...manifestMap.keys(), ...diskDirs])].sort();
  const components = pluginNames.map((p) => planSinglePlugin(p, pluginsDir, manifestMap.get(p), snapshotRevs));
  return {
    mode: "dry-run",
    writeAllowed: false,
    canvasId: manifest.canvasId,
    snapshotRevision: normalizeRevision(snapshot.revision),
    summary: summarizePlans(components),
    components,
  };
}
