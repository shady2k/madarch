import fs from "node:fs";
import path from "node:path";
import { normalizeRevision } from "./revisions.ts";
import { scanPluginDir } from "./storybook-scan.ts";
import type { ComponentStatus, DoopManifest, DoopSnapshot, ManifestComponent } from "./types.ts";

export type StorybookPlanAction =
  | "skip_non_component"
  | "needs_stories"
  | "ready_to_link"
  | "ready_to_sync"
  | "revision_changed"
  | "in_sync"
  | "missing_in_snapshot"
  | "missing_revision";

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
  missingInSnapshot: number;
  missingRevision: number;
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

type SnapshotTarget = { kind: "none" } | { kind: "missing" } | { kind: "present"; revision: string | null };

function resolveLinkedAction(entry: ManifestComponent, snapshotRevision: string): StorybookPlanAction {
  const approved = normalizeRevision(entry.approvedRevision);
  if (approved !== null && approved !== snapshotRevision) return "revision_changed";
  if (entry.status === "synced" && approved === snapshotRevision) return "in_sync";
  return "ready_to_sync";
}

function resolveTargetAction(entry: ManifestComponent, target: SnapshotTarget): StorybookPlanAction {
  if (target.kind === "missing") return "missing_in_snapshot";
  if (target.kind !== "present" || target.revision === null) return "missing_revision";
  return resolveLinkedAction(entry, target.revision);
}

function resolveAction(
  slot: string | null,
  storyFiles: readonly string[],
  entry: ManifestComponent | undefined,
  target: SnapshotTarget,
): StorybookPlanAction {
  if (slot === "theme") return "skip_non_component";
  if (storyFiles.length === 0) return "needs_stories";
  if (!entry || entry.doopComponentId === null) return "ready_to_link";
  return resolveTargetAction(entry, target);
}

function resolveSnapshotTarget(
  doopComponentId: string | null,
  snapshotRevs: ReadonlyMap<string, string | null>,
): SnapshotTarget {
  if (doopComponentId === null) return { kind: "none" };
  if (!snapshotRevs.has(doopComponentId)) return { kind: "missing" };
  return { kind: "present", revision: snapshotRevs.get(doopComponentId) ?? null };
}

function unlistedSourcePath(pluginsDir: string, plugin: string): string {
  const joined = path.join(pluginsDir, plugin);
  return path.isAbsolute(pluginsDir) ? joined : path.posix.normalize(joined.replaceAll("\\", "/"));
}

function planSinglePlugin(
  plugin: string,
  pluginsDir: string,
  entry: ManifestComponent | undefined,
  snapshotRevs: ReadonlyMap<string, string | null>,
): StorybookComponentPlan {
  const meta = scanPluginDir(pluginsDir, plugin);
  const binding = entry ?? {
    sourcePath: unlistedSourcePath(pluginsDir, plugin),
    doopComponentId: null,
    approvedRevision: null,
    status: "unlisted" as const,
  };
  const target = resolveSnapshotTarget(binding.doopComponentId, snapshotRevs);
  const snapshotRevision = target.kind === "present" ? target.revision : null;
  return {
    plugin,
    sourcePath: binding.sourcePath,
    ...meta,
    doopComponentId: binding.doopComponentId,
    approvedRevision: normalizeRevision(binding.approvedRevision),
    snapshotRevision,
    status: binding.status,
    action: resolveAction(meta.slot, meta.storyFiles, entry, target),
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
    missingInSnapshot: count("missing_in_snapshot"),
    missingRevision: count("missing_revision"),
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
