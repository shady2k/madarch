import { afterEach, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildDriftReport } from "../tools/doop-sync/drift.ts";
import type { DoopManifest, DoopSnapshot, ManifestComponent } from "../tools/doop-sync/types.ts";

const CANVAS = "2Mw4H2grE_";
const CSS = `:root { --text: #181614; }\n@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { --text: #f5f2ec; } }\n`;
const tempDirs: string[] = [];
const mc = (plugin: string, id: string, status: ManifestComponent["status"], rev: string | null) =>
  ({
    plugin,
    doopComponentId: id,
    approvedRevision: rev,
    sourcePath: `plugins/ui/${plugin}`,
    status,
  }) satisfies ManifestComponent;
const mkManifest = (components: ManifestComponent[]): DoopManifest => ({
  schemaVersion: 1,
  canvasId: CANVAS,
  components,
});
const mkPlugins = (names: readonly string[]): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doop-sync-rev-"));
  tempDirs.push(dir);
  for (const name of names) fs.mkdirSync(path.join(dir, name), { recursive: true });
  return dir;
};
afterEach(() => {
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop() ?? "", { recursive: true, force: true });
});

test("detects single-component revision bump and checks draft approvedRevision", () => {
  const manifest = mkManifest([mc("type-catalog", "cjhi7ga605", "synced", "7"), mc("button", "cbtn", "draft", "3")]);
  const pluginsDir = mkPlugins(["type-catalog", "button"]);
  const base: DoopSnapshot = {
    canvasId: CANVAS,
    revision: "snapshot-2026-12-22T00:00Z",
    tokens: [],
    components: [
      { id: "cjhi7ga605", name: "TypeCatalog", revision: 7 },
      { id: "cbtn", name: "Button", revision: "3" },
    ],
  };
  const clean = buildDriftReport(CSS, base, manifest, pluginsDir);
  expect([clean.hasDrift, clean.components.revisionMismatches, clean.components.revisionWarnings]).toEqual([
    false,
    [],
    [],
  ]);
  expect(clean.components.synced[0]?.revision).toBe("7");
  const bumped = buildDriftReport(
    CSS,
    {
      ...base,
      components: [
        { id: "cjhi7ga605", name: "TypeCatalog", revision: 8 },
        { id: "cbtn", name: "Button", revision: "3" },
      ],
    },
    manifest,
    pluginsDir,
  );
  expect(bumped.hasDrift).toBe(true);
  expect(bumped.components.revisionMismatches).toEqual([
    { id: "cjhi7ga605", plugin: "type-catalog", approvedRevision: "7", snapshotRevision: "8" },
  ]);
});

test("flags uniform export timestamps matching snapshot revision", () => {
  const pluginsDir = mkPlugins(["a", "b"]);
  const stamp = "snapshot-2026-12-21T20:35Z";
  const manifest = mkManifest([mc("a", "1", "synced", stamp), mc("b", "2", "synced", stamp)]);
  const report = buildDriftReport(
    CSS,
    {
      canvasId: CANVAS,
      revision: stamp,
      tokens: [],
      components: [
        { id: "1", name: "A", revision: stamp },
        { id: "2", name: "B", revision: stamp },
      ],
    },
    manifest,
    pluginsDir,
  );
  expect([report.hasDrift, report.components.revisionWarnings[0]?.kind]).toEqual([true, "matches_snapshot_revision"]);
});

test("flags uniform ISO timestamps and 3+ identical component revisions", () => {
  const pluginsDir = mkPlugins(["a", "b", "c"]);
  const unpinned = [mc("a", "1", "synced", null), mc("b", "2", "synced", null), mc("c", "3", "synced", null)];
  const iso = buildDriftReport(
    CSS,
    {
      canvasId: CANVAS,
      tokens: [],
      components: [
        { id: "1", name: "A", revision: "2026-12-21T20:35Z" },
        { id: "2", name: "B", revision: "2026-12-21T20:35Z" },
      ],
    },
    mkManifest(unpinned.slice(0, 2)),
    pluginsDir,
  );
  const threeSame = buildDriftReport(
    CSS,
    {
      canvasId: CANVAS,
      tokens: [],
      components: [
        { id: "1", name: "A", revision: 5 },
        { id: "2", name: "B", revision: 5 },
        { id: "3", name: "C", revision: 5 },
      ],
    },
    mkManifest(unpinned),
    pluginsDir,
  );
  expect(iso.components.revisionWarnings[0]?.kind).toBe("uniform_export_timestamp");
  expect(threeSame.components.revisionWarnings[0]?.kind).toBe("uniform_component_revision");
});
