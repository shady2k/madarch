import { expect, test } from "bun:test";
import fs from "node:fs";
import { buildDriftReport } from "../tools/doop-sync/drift.ts";
import { looksLikeExportTimestamp, normalizeRevision } from "../tools/doop-sync/revisions.ts";
import { loadManifest, loadSnapshot } from "../tools/doop-sync/types.ts";

const TOKENS_PATH = "plugins/ui/theme-default/src/styles/tokens.css";
const MANIFEST_PATH = "design/doop-manifest.json";
const SNAPSHOT_PATH = "design/doop-snapshot.json";
const PLUGINS_DIR = "plugins/ui";
const EXPECTED_MATCHED_TOKENS = 143;
const EXPECTED_CODE_ONLY_TOKENS = [
  "--fs-code-line",
  "--fs-h1",
  "--fs-h4",
  "--fs-h5",
  "--fs-h6",
  "--fs-home-lead",
  "--fs-home-lead-mobile",
  "--fs-home-title",
  "--fs-home-title-mobile",
  "--leading",
  "--nav-shadow",
  "--prose",
  "--shadow-high",
  "--shadow-low",
  "--shadow-medium",
];
const EXPECTED_DRAFT_PLUGINS: string[] = [];
const EXPECTED_UNLINKED_PLUGINS = [
  "code-frame",
  "collection-view",
  "component-inspector",
  "confirmation-panel",
  "dependency-view",
  "dropdown-menu",
  "form",
  "icon",
  "inline-content",
  "language-switcher",
  "metadata-line",
  "offline-action",
  "page-loading",
  "plugin-directory",
  "plugin-switch",
  "reader-role-switcher",
  "relations",
  "server-folder-picker",
  "space-switcher",
  "stack",
  "syntax-token",
  "technical-text",
  "text",
  "theme-default",
  "toast",
  "tooltip",
  "trace-tree",
  "typography",
  "view-inspector",
  "view-options",
  "view-selector",
  "view-tools",
  "workspace-navigation",
];

function loadCommitted() {
  const css = fs.readFileSync(TOKENS_PATH, "utf8");
  const manifest = loadManifest(MANIFEST_PATH);
  const snapshot = loadSnapshot(SNAPSHOT_PATH, { requireTokens: true, requireComponents: true });
  return { css, manifest, snapshot };
}

test("committed Doop snapshot, manifest, and tokens have zero token/binding/revision drift", () => {
  const { css, manifest, snapshot } = loadCommitted();
  expect(snapshot.canvasId).toBe(manifest.canvasId);
  const report = buildDriftReport(css, snapshot, manifest, PLUGINS_DIR);
  expect(report.tokens.matched).toBeGreaterThanOrEqual(EXPECTED_MATCHED_TOKENS);
  expect(report.tokens.codeOnly).toEqual(EXPECTED_CODE_ONLY_TOKENS);
  expect(report.tokens.changed).toEqual([]);
  expect(report.tokens.missingInCode).toEqual([]);
  expect(report.tokens.darkBlockMismatches).toEqual([]);
  expect(report.components.duplicateBindings).toEqual([]);
  expect(report.components.missingPluginTargets).toEqual([]);
  expect(report.components.missingInSnapshot).toEqual([]);
  expect(report.components.revisionMismatches).toEqual([]);
  expect(report.components.revisionWarnings).toEqual([]);
  expect(report.components.synced.length).toBe(73);
  expect(report.components.draft.map((c) => c.plugin).sort()).toEqual(EXPECTED_DRAFT_PLUGINS);
  expect(report.components.unlinkedPlugins).toEqual(EXPECTED_UNLINKED_PLUGINS);
});

test("every linked manifest entry pins a real per-component Doop revision", () => {
  const { manifest, snapshot } = loadCommitted();
  const snapRev = normalizeRevision(snapshot.revision);
  const byId = new Map(snapshot.components.map((comp) => [comp.id, comp]));
  const linked = manifest.components.filter((entry) => entry.status === "draft" || entry.status === "synced");
  expect(linked.length).toBe(73);
  for (const entry of linked) {
    expect(entry.doopComponentId).not.toBeNull();
    const id = entry.doopComponentId ?? "";
    const approved = normalizeRevision(entry.approvedRevision);
    const snapComp = byId.get(id);
    expect(approved).not.toBeNull();
    expect(approved).not.toBe(snapRev);
    expect(looksLikeExportTimestamp(approved ?? "")).toBe(false);
    expect(normalizeRevision(snapComp?.revision)).toBe(approved);
  }
});

test("drift gate fails on token regression, component revision bump, or uniform export stamp", () => {
  const { css, manifest, snapshot } = loadCommitted();
  const badTokenSnap = {
    ...snapshot,
    tokens: snapshot.tokens.map((tok, i) => (i === 0 ? { ...tok, light: "#010203" } : tok)),
  };
  expect(buildDriftReport(css, badTokenSnap, manifest, PLUGINS_DIR).tokens.changed.length).toBeGreaterThan(0);

  const bumpedSnap = {
    ...snapshot,
    components: snapshot.components.map((c) => (c.id === "c3bzlyr5bn" ? { ...c, revision: 999 } : c)),
  };
  expect(buildDriftReport(css, bumpedSnap, manifest, PLUGINS_DIR).components.revisionMismatches).toEqual([
    { id: "c3bzlyr5bn", plugin: "shell", approvedRevision: "20", snapshotRevision: "999" },
  ]);

  const stamp = "snapshot-2026-12-22T00:00Z";
  const uniformSnap = {
    ...snapshot,
    revision: stamp,
    components: snapshot.components.map((c) => ({ ...c, revision: stamp })),
  };
  expect(buildDriftReport(css, uniformSnap, manifest, PLUGINS_DIR).components.revisionWarnings[0]?.kind).toBe(
    "matches_snapshot_revision",
  );
});

test("drift gate distinguishes dropped synced Doop tokens from intentional CSS-only tokens", () => {
  const { css, manifest, snapshot } = loadCommitted();
  const dropped = snapshot.tokens[0];
  expect(dropped).toBeDefined();
  const droppedSnap = { ...snapshot, tokens: snapshot.tokens.slice(1) };
  const droppedReport = buildDriftReport(css, droppedSnap, manifest, PLUGINS_DIR);
  expect(droppedReport.tokens.codeOnly).not.toEqual(EXPECTED_CODE_ONLY_TOKENS);
  expect(droppedReport.tokens.codeOnly).toContain(dropped?.name ?? "");
  expect(droppedReport.tokens.matched).toBeLessThan(EXPECTED_MATCHED_TOKENS);

  const lostDarkSnap = {
    ...snapshot,
    tokens: snapshot.tokens.map((tok) => (tok.name === dropped?.name ? { name: tok.name, light: tok.light } : tok)),
  };
  expect(buildDriftReport(css, lostDarkSnap, manifest, PLUGINS_DIR).tokens.matched).toBeLessThan(
    EXPECTED_MATCHED_TOKENS,
  );
});
