import { afterEach, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseTokensCss } from "../tools/doop-sync/css.ts";
import { buildDriftReport } from "../tools/doop-sync/drift.ts";
import { normalizeTokenValue, resolveAliases } from "../tools/doop-sync/normalize.ts";
import { runCli } from "../tools/doop-sync/run.ts";
import type { ComponentStatus, DoopManifest, DoopSnapshot, ManifestComponent } from "../tools/doop-sync/types.ts";

const tempDirs: string[] = [];
const SAMPLE_CSS = `/* Header comment */
:root {
  --surface-page: #faf9f7;
  --bg-page: var(--surface-page);
  --border: rgba(25, 23, 20, 0.09); /* keep inline comment */
  --text: #181614;
  --leading: 1.45;
}
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
    --surface-page: #181614;
    --bg-page: var(--surface-page);
    --border: rgba(255, 252, 245, 0.08);
    --text: #f5f2ec;
  }
}
:root[data-theme="light"] {
  color-scheme: light;
}
:root[data-theme="dark"],
:root[data-doop-theme="dark"],
[data-doop-theme="dark"] {
  --surface-page: #181614;
  --bg-page: var(--surface-page);
  --border: rgba(255, 252, 245, 0.08);
  --text: #f5f2ec;
}
`;

const mc = (
  plugin: string,
  doopComponentId: string,
  status: ComponentStatus,
  approvedRevision: string | null = null,
): ManifestComponent => ({ plugin, doopComponentId, approvedRevision, sourcePath: `plugins/ui/${plugin}`, status });

const mkManifest = (components: ManifestComponent[]): DoopManifest => ({
  schemaVersion: 1,
  canvasId: "2Mw4H2grE_",
  components,
});

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doop-sync-test-"));
  tempDirs.push(dir);
  return dir;
}

function writeJson(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
}

function makePlugins(root: string, names: readonly string[]): string {
  const dir = path.join(root, "plugins/ui");
  fs.mkdirSync(dir, { recursive: true });
  for (const name of names) fs.mkdirSync(path.join(dir, name), { recursive: true });
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("parseTokensCss handles nested @media dark and [data-theme=dark]", () => {
  const parsed = parseTokensCss(SAMPLE_CSS);
  expect(parsed.lightMap.get("--surface-page")).toBe("#faf9f7");
  expect(parsed.darkMediaMap.get("--surface-page")).toBe("#181614");
  expect(parsed.darkSelectorMap.get("--border")).toBe("rgba(255, 252, 245, 0.08)");
  expect(parsed.lightMap.has("color-scheme")).toBe(false);
  expect(parsed.allNames).toEqual(["--bg-page", "--border", "--leading", "--surface-page", "--text"]);
});

test("normalizeTokenValue and resolveAliases handle hex, rgba, and cycles", () => {
  expect(normalizeTokenValue("#fff")).toBe(normalizeTokenValue("rgb(255, 255, 255)"));
  expect(normalizeTokenValue("#19171417")).toBe(normalizeTokenValue("rgba(25, 23, 20, 0.09)"));
  expect(normalizeTokenValue("#fffcf514")).toBe(normalizeTokenValue("rgba(255, 252, 245, 0.08)"));
  expect(normalizeTokenValue("#0008")).toBe(normalizeTokenValue("rgba(0, 0, 0, 0.533)"));
  const cyclic = new Map([
    ["--a", "var(--b)"],
    ["--b", "var(--a)"],
  ]);
  expect(resolveAliases("var(--a)", cyclic)).toBe("var(--a)");
});

test("buildDriftReport matches hex/rgba, resolves aliases, and ignores code_only", () => {
  const pluginsDir = makePlugins(makeTempDir(), ["button"]);
  const snapshot: DoopSnapshot = {
    canvasId: "2Mw4H2grE_",
    tokens: [
      { name: "--surface-page", light: "#FAF9F7", dark: "#181614" },
      { name: "--bg-page", light: "#faf9f7", dark: "#181614" },
      { name: "--border", light: "#19171417", dark: "#fffcf514" },
      { name: "--text", light: "#181614", dark: "#f5f2ec" },
    ],
    components: [{ id: "cmp-btn", name: "Button", sourcePath: "plugins/ui/button", revision: "r1" }],
  };
  const report = buildDriftReport(
    SAMPLE_CSS,
    snapshot,
    mkManifest([mc("button", "cmp-btn", "synced", "r1")]),
    pluginsDir,
  );
  expect(report.hasDrift).toBe(false);
  expect(report.tokens.changed).toEqual([]);
  expect(report.tokens.codeOnly).toEqual(["--leading"]);
  expect(report.components.synced.map((c) => c.id)).toEqual(["cmp-btn"]);
  expect(report.components.unlinkedPlugins).toEqual([]);
});

test("buildDriftReport classifies synced, legacy_v1, draft, unlinked, and missing plugins", () => {
  const pluginsDir = makePlugins(makeTempDir(), ["button", "card"]);
  const manifest = mkManifest([
    mc("button", "c1", "synced", "1"),
    mc("draft-box", "c2", "draft"),
    mc("missing", "c5", "synced"),
  ]);
  const snapshot: DoopSnapshot = {
    tokens: [],
    components: [
      { id: "c1", name: "Button", revision: "1" },
      { id: "c2", name: "DraftBox" },
      { id: "c3", name: "OldCard", sourcePath: "src/components/OldCard.tsx" },
      { id: "c4", name: "StoryBadge", description: "Storybook: badge/default" },
      { id: "c5", name: "Ghost" },
      { id: "c6", name: "CollectionView" },
    ],
  };
  const report = buildDriftReport(SAMPLE_CSS, snapshot, manifest, pluginsDir);
  expect(report.hasDrift).toBe(true);
  expect(report.components.synced.map((c) => c.id)).toEqual(["c1"]);
  expect(report.components.draft.map((c) => c.id)).toEqual(["c2"]);
  expect(report.components.legacyV1.map((c) => c.id)).toEqual(["c3", "c4"]);
  expect(report.components.unlinked.map((c) => c.id)).toEqual(["c5", "c6"]);
  expect(report.components.missingPluginTargets).toEqual(["missing (plugins/ui/missing)"]);
  expect(report.components.unlinkedPlugins).toEqual(["card"]);
});

test("buildDriftReport flags mismatch between @media dark and [data-theme=dark]", () => {
  const css = SAMPLE_CSS.replace("  --text: #f5f2ec;\n}", "  --text: #e0ddd6;\n}");
  const report = buildDriftReport(css, { tokens: [], components: [] }, mkManifest([]), path.join(makeTempDir(), "ui"));
  expect(report.hasDrift).toBe(true);
  expect(report.tokens.darkBlockMismatches.map((m) => m.name)).toEqual(["--text"]);
});

test("CLI drift exits 1 on mismatch and 0 when clean", () => {
  const dir = makeTempDir();
  const [tokensPath, manifestPath, snapshotPath] = [
    path.join(dir, "tokens.css"),
    path.join(dir, "m.json"),
    path.join(dir, "s.json"),
  ];
  const pluginsDir = makePlugins(dir, []);
  fs.writeFileSync(tokensPath, SAMPLE_CSS, "utf8");
  writeJson(manifestPath, mkManifest([]));
  writeJson(snapshotPath, { tokens: [{ name: "--text", light: "#111111", dark: "#f5f2ec" }], components: [] });
  const base = [
    "--snapshot",
    snapshotPath,
    "--tokens",
    tokensPath,
    "--manifest",
    manifestPath,
    "--plugins-dir",
    pluginsDir,
  ];
  const out: string[] = [];
  expect(runCli(["drift", ...base, "--json"], (line) => out.push(line))).toBe(1);
  const parsed = JSON.parse(out.join("\n")) as { tokens: { changed: Array<{ name: string }> } };
  expect(parsed.tokens.changed.map((c) => c.name)).toEqual(["--text"]);
  writeJson(snapshotPath, { tokens: [{ name: "--text", light: "#181614", dark: "#f5f2ec" }], components: [] });
  expect(runCli(["drift", ...base], () => undefined)).toBe(0);
});

test("CLI sync-tokens defaults to dry-run and --write preserves aliases, comments, and code_only", () => {
  const dir = makeTempDir();
  const [tokensPath, snapshotPath] = [path.join(dir, "tokens.css"), path.join(dir, "snapshot.json")];
  fs.writeFileSync(tokensPath, SAMPLE_CSS, "utf8");
  writeJson(snapshotPath, {
    tokens: [
      { name: "--bg-page", light: "#222222", dark: "#000000" },
      { name: "--border", light: "#19171433", dark: "#fffcf526" },
      { name: "--text", light: "#201e1c", dark: "#f0ede6" },
    ],
    components: [],
  });
  const dryOut: string[] = [];
  expect(runCli(["sync-tokens", "--snapshot", snapshotPath, "--tokens", tokensPath], (line) => dryOut.push(line))).toBe(
    0,
  );
  expect(fs.readFileSync(tokensPath, "utf8")).toBe(SAMPLE_CSS);
  expect(dryOut.join("\n")).toContain("[skip_alias] light:--bg-page");
  expect(runCli(["sync-tokens", "--snapshot", snapshotPath, "--tokens", tokensPath, "--write"], () => undefined)).toBe(
    0,
  );
  const updated = fs.readFileSync(tokensPath, "utf8");
  expect(updated).toContain("/* Header comment */");
  expect(updated).toContain("--bg-page: var(--surface-page);");
  expect(updated).toContain("--leading: 1.45;");
  expect(updated).toContain("--border: rgba(25, 23, 20, 0.2); /* keep inline comment */");
  expect(updated).toContain("--text: #201e1c;");
  expect(updated.split("--text: #f0ede6;").length - 1).toBe(2);
  expect(updated.split("--border: rgba(255, 252, 245, 0.149);").length - 1).toBe(2);
});

test("design/doop-manifest.json lists all 34 plugins/ui entries as unlinked", () => {
  const manifest = JSON.parse(fs.readFileSync("design/doop-manifest.json", "utf8")) as DoopManifest;
  const dirs = fs
    .readdirSync("plugins/ui", { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  expect(manifest.canvasId).toBe("2Mw4H2grE_");
  expect(dirs.length).toBe(34);
  expect(manifest.components.map((c) => c.plugin)).toEqual(dirs);
  expect(manifest.components.every((c) => c.status === "unlinked" && c.doopComponentId === null)).toBe(true);
});
