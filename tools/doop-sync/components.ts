import fs from "node:fs";
import path from "node:path";
import type { ComponentStatus, DoopManifest, DoopSnapshot, ManifestComponent, SnapshotComponent } from "./types.ts";

export type ClassifiedComponent = {
  id: string;
  name: string;
  status: ComponentStatus;
  plugin: string | null;
  sourcePath: string | null;
};

export type RevisionMismatch = { id: string; plugin: string; approvedRevision: string; snapshotRevision: string };

export type ComponentDrift = {
  synced: ClassifiedComponent[];
  draft: ClassifiedComponent[];
  legacyV1: ClassifiedComponent[];
  unlinked: ClassifiedComponent[];
  missingPluginTargets: string[];
  missingInSnapshot: string[];
  revisionMismatches: RevisionMismatch[];
  unlinkedPlugins: string[];
};

const LEGACY_PATH_RE = /(?:^|\/)src\/components(?:\/|$)/;
const STORYBOOK_RE = /storybook:/i;

const isLegacyV1 = (comp: SnapshotComponent): boolean =>
  LEGACY_PATH_RE.test((comp.sourcePath ?? "").replaceAll("\\", "/")) || STORYBOOK_RE.test(comp.description ?? "");

function pluginDirExists(pluginsDir: string, plugin: string): boolean {
  if (plugin.length === 0 || plugin === "." || plugin === ".." || path.basename(plugin) !== plugin) return false;
  const full = path.join(pluginsDir, plugin);
  return fs.existsSync(full) && fs.statSync(full).isDirectory();
}

function listPluginDirs(pluginsDir: string): string[] {
  if (!fs.existsSync(pluginsDir)) return [];
  return fs
    .readdirSync(pluginsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

function checkRevision(comp: SnapshotComponent, entry: ManifestComponent, out: RevisionMismatch[]): void {
  if (entry.approvedRevision === null || comp.revision === undefined || comp.revision === null) return;
  const snapRev = String(comp.revision);
  if (snapRev !== entry.approvedRevision) {
    out.push({
      id: comp.id,
      plugin: entry.plugin,
      approvedRevision: entry.approvedRevision,
      snapshotRevision: snapRev,
    });
  }
}

function classifyComponent(
  comp: SnapshotComponent,
  entry: ManifestComponent | undefined,
  pluginsDir: string,
  missingPluginTargets: string[],
  revisionMismatches: RevisionMismatch[],
): ClassifiedComponent {
  const base = { id: comp.id, name: comp.name };
  if (!entry) {
    const status = isLegacyV1(comp) ? "legacy_v1" : "unlinked";
    return { ...base, status, plugin: null, sourcePath: comp.sourcePath ?? null };
  }
  if (entry.status === "unlinked") {
    const status = isLegacyV1(comp) ? "legacy_v1" : "unlinked";
    return { ...base, status, plugin: entry.plugin, sourcePath: entry.sourcePath };
  }
  if (entry.status !== "synced") {
    return { ...base, status: entry.status, plugin: entry.plugin, sourcePath: entry.sourcePath };
  }
  if (!pluginDirExists(pluginsDir, entry.plugin)) {
    missingPluginTargets.push(`${entry.plugin} (${entry.sourcePath})`);
    return { ...base, status: "unlinked", plugin: entry.plugin, sourcePath: entry.sourcePath };
  }
  checkRevision(comp, entry, revisionMismatches);
  return { ...base, status: "synced", plugin: entry.plugin, sourcePath: entry.sourcePath };
}

export function bucketComponents(snapshot: DoopSnapshot, manifest: DoopManifest, pluginsDir: string): ComponentDrift {
  const byId = new Map<string, ManifestComponent>();
  const linked = new Set<string>();
  for (const item of manifest.components) {
    if (!item.doopComponentId) continue;
    byId.set(item.doopComponentId, item);
    linked.add(item.plugin);
  }
  const buckets = {
    synced: [] as ClassifiedComponent[],
    draft: [] as ClassifiedComponent[],
    legacyV1: [] as ClassifiedComponent[],
    unlinked: [] as ClassifiedComponent[],
  };
  const missingPluginTargets: string[] = [];
  const revisionMismatches: RevisionMismatch[] = [];
  const seen = new Set<string>();
  for (const comp of snapshot.components) {
    seen.add(comp.id);
    const classified = classifyComponent(comp, byId.get(comp.id), pluginsDir, missingPluginTargets, revisionMismatches);
    buckets[classified.status === "legacy_v1" ? "legacyV1" : classified.status].push(classified);
  }
  const missingInSnapshot = manifest.components
    .filter((item) => item.status === "synced" && item.doopComponentId !== null && !seen.has(item.doopComponentId))
    .map((item) => `${item.plugin} (${item.doopComponentId ?? ""})`);
  const unlinkedPlugins = listPluginDirs(pluginsDir).filter((name) => !linked.has(name));
  return { ...buckets, missingPluginTargets, missingInSnapshot, revisionMismatches, unlinkedPlugins };
}
