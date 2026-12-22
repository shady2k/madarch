import fs from "node:fs";
import path from "node:path";
import type { RevisionMismatch, RevisionWarning } from "./revisions.ts";
import { checkRevision, detectRevisionWarnings, normalizeRevision } from "./revisions.ts";
import type { ComponentStatus, DoopManifest, DoopSnapshot, ManifestComponent, SnapshotComponent } from "./types.ts";

export type { RevisionMismatch } from "./revisions.ts";
export type ClassifiedComponent = {
  id: string;
  name: string;
  status: ComponentStatus;
  plugin: string | null;
  sourcePath: string | null;
  revision: string | null;
};
export type ComponentDrift = {
  synced: ClassifiedComponent[];
  draft: ClassifiedComponent[];
  legacyV1: ClassifiedComponent[];
  unlinked: ClassifiedComponent[];
  duplicateBindings: string[];
  missingPluginTargets: string[];
  missingInSnapshot: string[];
  revisionMismatches: RevisionMismatch[];
  revisionWarnings: RevisionWarning[];
  unlinkedPlugins: string[];
};

const LEGACY_PATH_RE = /(?:^|\/)src\/components(?:\/|$)/;
const STORYBOOK_RE = /storybook:/i;
const normalizeSourcePath = (raw: string): string => path.posix.normalize(raw.replaceAll("\\", "/")).replace(/\/$/, "");
const isLegacyV1 = (comp: SnapshotComponent): boolean =>
  LEGACY_PATH_RE.test((comp.sourcePath ?? "").replaceAll("\\", "/")) || STORYBOOK_RE.test(comp.description ?? "");
const isSafePluginName = (plugin: string): boolean =>
  plugin.length > 0 && plugin !== "." && plugin !== ".." && !plugin.includes("\\") && path.basename(plugin) === plugin;

function pluginDirExists(pluginsDir: string, plugin: string): boolean {
  if (!isSafePluginName(plugin)) return false;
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

function targetProblem(entry: ManifestComponent, pluginsDir: string): string | null {
  if (!isSafePluginName(entry.plugin)) return `${entry.plugin} (invalid plugin name)`;
  const expected = `plugins/ui/${entry.plugin}`;
  if (normalizeSourcePath(entry.sourcePath) !== expected) {
    return `${entry.plugin} (sourcePath mismatch: ${entry.sourcePath} != ${expected})`;
  }
  return pluginDirExists(pluginsDir, entry.plugin) ? null : `${entry.plugin} (${entry.sourcePath})`;
}

type IndexAcc = {
  byId: Map<string, ManifestComponent>;
  seenPlugins: Map<string, ManifestComponent>;
  ambiguousIds: Set<string>;
  duplicateBindings: string[];
  invalidManifestTargets: string[];
};

function recordManifestItem(item: ManifestComponent, acc: IndexAcc): void {
  const prevPlugin = acc.seenPlugins.get(item.plugin);
  if (prevPlugin) {
    acc.duplicateBindings.push(`plugin ${item.plugin}`);
    if (prevPlugin.doopComponentId) acc.ambiguousIds.add(prevPlugin.doopComponentId);
    if (item.doopComponentId) acc.ambiguousIds.add(item.doopComponentId);
  }
  acc.seenPlugins.set(item.plugin, item);
  if (!item.doopComponentId) {
    if (item.status === "synced") acc.invalidManifestTargets.push(`${item.plugin} (synced without doopComponentId)`);
    return;
  }
  const existing = acc.byId.get(item.doopComponentId);
  if (existing) {
    acc.ambiguousIds.add(item.doopComponentId);
    acc.duplicateBindings.push(`doopComponentId ${item.doopComponentId}: ${existing.plugin}, ${item.plugin}`);
    return;
  }
  acc.byId.set(item.doopComponentId, item);
}

function indexManifest(manifest: DoopManifest): IndexAcc & { linked: Set<string> } {
  const acc: IndexAcc = {
    byId: new Map(),
    seenPlugins: new Map(),
    ambiguousIds: new Set(),
    duplicateBindings: [],
    invalidManifestTargets: [],
  };
  for (const item of manifest.components) recordManifestItem(item, acc);
  for (const id of acc.ambiguousIds) acc.byId.delete(id);
  return { ...acc, linked: new Set([...acc.byId.values()].map((item) => item.plugin)) };
}

function classifyNonSynced(
  comp: SnapshotComponent,
  entry: ManifestComponent,
  base: Pick<ClassifiedComponent, "id" | "name" | "revision">,
  revisionMismatches: RevisionMismatch[],
): ClassifiedComponent {
  if (entry.status === "draft") checkRevision(comp, entry, revisionMismatches);
  const status = entry.status === "unlinked" && isLegacyV1(comp) ? "legacy_v1" : entry.status;
  return { ...base, status, plugin: entry.plugin, sourcePath: entry.sourcePath };
}

function classifyComponent(
  comp: SnapshotComponent,
  entry: ManifestComponent | undefined,
  pluginsDir: string,
  missingPluginTargets: string[],
  revisionMismatches: RevisionMismatch[],
): ClassifiedComponent {
  const base = { id: comp.id, name: comp.name, revision: normalizeRevision(comp.revision) };
  if (!entry) {
    return {
      ...base,
      status: isLegacyV1(comp) ? "legacy_v1" : "unlinked",
      plugin: null,
      sourcePath: comp.sourcePath ?? null,
    };
  }
  if (entry.status !== "synced") return classifyNonSynced(comp, entry, base, revisionMismatches);
  const problem = targetProblem(entry, pluginsDir);
  if (problem !== null) {
    missingPluginTargets.push(problem);
    return { ...base, status: "unlinked", plugin: entry.plugin, sourcePath: entry.sourcePath };
  }
  checkRevision(comp, entry, revisionMismatches);
  return { ...base, status: "synced", plugin: entry.plugin, sourcePath: entry.sourcePath };
}

export function bucketComponents(snapshot: DoopSnapshot, manifest: DoopManifest, pluginsDir: string): ComponentDrift {
  const idx = indexManifest(manifest);
  const buckets = {
    synced: [] as ClassifiedComponent[],
    draft: [] as ClassifiedComponent[],
    legacyV1: [] as ClassifiedComponent[],
    unlinked: [] as ClassifiedComponent[],
  };
  const missingPluginTargets = [...idx.invalidManifestTargets];
  const revisionMismatches: RevisionMismatch[] = [];
  const seen = new Set<string>();
  for (const comp of snapshot.components) {
    seen.add(comp.id);
    const classified = classifyComponent(
      comp,
      idx.byId.get(comp.id),
      pluginsDir,
      missingPluginTargets,
      revisionMismatches,
    );
    buckets[classified.status === "legacy_v1" ? "legacyV1" : classified.status].push(classified);
  }
  const missingInSnapshot = [...idx.byId.values()]
    .filter((entry) => entry.status === "synced" && !seen.has(entry.doopComponentId ?? ""))
    .map((entry) => `${entry.plugin} (${entry.doopComponentId ?? ""})`);
  const unlinkedPlugins = listPluginDirs(pluginsDir).filter((plugin) => !idx.linked.has(plugin));
  const revisionWarnings = detectRevisionWarnings(snapshot.components, snapshot.revision);
  return {
    ...buckets,
    duplicateBindings: idx.duplicateBindings,
    missingPluginTargets,
    missingInSnapshot,
    revisionMismatches,
    revisionWarnings,
    unlinkedPlugins,
  };
}
