import type { GraphRow } from "../packages/contracts/graph/src/index.ts";
import { afterEach, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseTokensCss } from "../tools/doop-sync/css.ts";
import { buildDriftReport } from "../tools/doop-sync/drift.ts";
import { normalizeTokenValue, resolveAliases } from "../tools/doop-sync/normalize.ts";
import { runCli } from "../tools/doop-sync/run.ts";
import type { ComponentStatus, DoopManifest, DoopSnapshot, ManifestComponent } from "../tools/doop-sync/types.ts";

const CANVAS = "2Mw4H2grE_";
const tempDirs: string[] = [];
const SAMPLE_CSS = `/* Header */
:root { --surface-page: #faf9f7; --bg-page: var(--surface-page); --border: rgba(25, 23, 20, 0.09); /* keep inline comment */ --text: /* contrast baseline */ #181614; --leading: 1.45; }
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { --surface-page: #181614; --bg-page: var(--surface-page); --border: rgba(255, 252, 245, 0.08); --text: #f5f2ec; } }
:root[data-theme="light"] { color-scheme: light; }
:root[data-theme="dark"], :root[data-doop-theme="dark"], [data-doop-theme="dark"] { --surface-page: #181614; --bg-page: var(--surface-page); --border: rgba(255, 252, 245, 0.08); --text: #f5f2ec; }
`;
const mc = (p: string, id: string | null, s: ComponentStatus, rev: string | null = null, sp = `plugins/ui/${p}`) =>
  ({ plugin: p, doopComponentId: id, approvedRevision: rev, sourcePath: sp, status: s }) satisfies ManifestComponent;
const mkMan = (components: ManifestComponent[]): DoopManifest => ({ schemaVersion: 1, canvasId: CANVAS, components });
const mkSnap = (tokens: DoopSnapshot["tokens"], components: DoopSnapshot["components"] = [], canvasId = CANVAS) => ({
  canvasId,
  tokens,
  components,
});
const noop = (): void => undefined;
const runOut = (argv: string[]): { code: number; out: string } => {
  const lines: string[] = [];
  return { code: runCli(argv, (l) => lines.push(l), noop), out: lines.join("\n") };
};
const mkDir = (): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doop-sync-test-"));
  tempDirs.push(dir);
  return dir;
};
const wJson = (p: string, data: GraphRow): void => {
  fs.writeFileSync(p, `${JSON.stringify(data, null, 2)}\n`, "utf8");
};
const mkPlugins = (names: readonly string[]): string => {
  const dir = path.join(mkDir(), "plugins/ui");
  fs.mkdirSync(dir, { recursive: true });
  for (const name of names) fs.mkdirSync(path.join(dir, name), { recursive: true });
  return dir;
};
const mkEnv = (css = SAMPLE_CSS) => {
  const dir = mkDir();
  const [tokens, manifest, snap] = ["tokens.css", "m.json", "s.json"].map((n) => path.join(dir, n));
  fs.writeFileSync(tokens ?? "", css, "utf8");
  wJson(manifest ?? "", mkMan([]));
  return { tokens: tokens ?? "", manifest: manifest ?? "", snap: snap ?? "", pluginsDir: mkPlugins([]) };
};
const COMP_FIXTURE = [
  { id: "c1", name: "Button", revision: "1" },
  { id: "c2", name: "DraftBox" },
  { id: "c3", name: "OldCard", sourcePath: "src/components/OldCard.tsx" },
  { id: "c4", name: "StoryBadge", description: "Storybook: badge/default" },
  { id: "c5", name: "Ghost" },
  { id: "c6", name: "CollectionView" },
  { id: "c7", name: "Renamed" },
  { id: "dup", name: "Dup" },
];
const MAN_FIXTURE = [
  mc("button", "c1", "synced", "1"),
  mc("card", "c7", "synced", "1", "plugins/ui/renamed-card"),
  mc("draft-box", "c2", "draft"),
  mc("missing", "c5", "synced"),
  mc("dup-a", "dup", "synced"),
  mc("dup-b", "dup", "synced"),
];
afterEach(() => {
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop() ?? "", { recursive: true, force: true });
});

test("parseTokensCss handles dark blocks, leading comments, data-theme=light, url(;), and bad CSS", () => {
  const css = `${SAMPLE_CSS}:root { --icon: url(data:image/png;base64,AAA); }\n:root[data-theme="light"] { --text: #222; }`;
  const p = parseTokensCss(css);
  expect([p.lightBaseMap.get("--text"), p.lightSelectorMap.get("--text")]).toEqual(["#181614", "#222"]);
  expect(p.lightBaseMap.get("--icon")).toBe("url(data:image/png;base64,AAA)");
  expect(p.darkMediaMap.get("--surface-page")).toBe("#181614");
  expect(p.darkSelectorMap.get("--border")).toBe("rgba(255, 252, 245, 0.08)");
  expect(p.lightBaseMap.has("color-scheme")).toBe(false);
  expect(() => parseTokensCss(':root { --a: "unclosed; }')).toThrow();
  expect(() => parseTokensCss(":root { --a: /* unclosed; }")).toThrow();
  expect(() => parseTokensCss(":root { --a: 1")).toThrow();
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

test("buildDriftReport matches clean tokens and separates dark/light theme contexts", () => {
  const cleanSnap = mkSnap(
    [
      { name: "--surface-page", light: "#FAF9F7", dark: "#181614" },
      { name: "--bg-page", light: "#faf9f7", dark: "#181614" },
      { name: "--border", light: "#19171417", dark: "#fffcf514" },
      { name: "--text", light: "#181614", dark: "#f5f2ec" },
    ],
    [{ id: "cmp-btn", name: "Button", sourcePath: "plugins/ui/button", revision: "r1" }],
  );
  const clean = buildDriftReport(
    SAMPLE_CSS,
    cleanSnap,
    mkMan([mc("button", "cmp-btn", "synced", "r1")]),
    mkPlugins(["button"]),
  );
  expect([clean.hasDrift, clean.tokens.codeOnly]).toEqual([false, ["--leading"]]);
  const split = `:root { --surface: #fff; --text: #111; }
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { --text: var(--surface); } }
:root[data-theme="dark"] { --surface: #181614; --text: #f5f2ec; }`;
  const darkTok = [
    { name: "--surface", light: "#fff", dark: "#181614" },
    { name: "--text", light: "#111", dark: "#f5f2ec" },
  ];
  expect(
    buildDriftReport(split, mkSnap(darkTok), mkMan([]), mkPlugins([])).tokens.darkBlockMismatches.map((m) => m.name),
  ).toEqual(["--surface", "--text"]);
  const lightCss = `${SAMPLE_CSS}:root[data-theme="light"] { --text: #333; }\n`;
  const lightTok = [{ name: "--text", light: "#181614", dark: "#f5f2ec" }];
  expect(
    buildDriftReport(lightCss, mkSnap(lightTok), mkMan([]), mkPlugins([])).tokens.changed.some(
      (c) => c.context === "light-selector",
    ),
  ).toBe(true);
});

test("buildDriftReport classifies components and checks sourcePath, duplicates, and revisions", () => {
  const r = buildDriftReport(
    SAMPLE_CSS,
    mkSnap([], COMP_FIXTURE),
    mkMan(MAN_FIXTURE),
    mkPlugins(["button", "card", "dup-a", "dup-b"]),
  );
  expect(r.components.synced.map((c) => c.id)).toEqual(["c1"]);
  expect(r.components.draft.map((c) => c.id)).toEqual(["c2"]);
  expect(r.components.legacyV1.map((c) => c.id)).toEqual(["c3", "c4"]);
  expect(r.components.unlinked.map((c) => c.id)).toEqual(["c5", "c6", "c7", "dup"]);
  expect(r.components.duplicateBindings).toEqual(["doopComponentId dup: dup-a, dup-b"]);
  expect(r.components.missingPluginTargets.some((t) => t.includes("sourcePath mismatch"))).toBe(true);
  const rev = buildDriftReport(
    SAMPLE_CSS,
    mkSnap([], [{ id: "c8", name: "NoRev" }]),
    mkMan([mc("no-rev", "c8", "synced", "2")]),
    mkPlugins(["no-rev"]),
  );
  expect(rev.components.revisionMismatches).toEqual([
    { id: "c8", plugin: "no-rev", approvedRevision: "2", snapshotRevision: "<missing>" },
  ]);
});

test("CLI drift and strict flags reject invalid options, wrong canvasId, and incomplete snapshots", () => {
  const e = mkEnv();
  wJson(e.snap, mkSnap([{ name: "--text", light: "#181614", dark: "#f5f2ec" }]));
  const base = ["--snapshot", e.snap, "--tokens", e.tokens, "--manifest", e.manifest, "--plugins-dir", e.pluginsDir];
  expect(runOut(["drift", ...base]).code).toBe(0);
  expect(runOut(["drift", "--snapshot", e.snap, "--write"]).code).toBe(1);
  expect(runOut(["sync-tokens", "--snapshot", e.snap, "--manifest", e.manifest]).code).toBe(1);
  wJson(e.snap, { canvasId: "OTHER", tokens: [{ name: "--text", light: "#111" }], components: [] });
  expect(runOut(["sync-tokens", "--snapshot", e.snap, "--tokens", e.tokens, "--write"]).code).toBe(1);
  wJson(e.snap, { canvasId: CANVAS, components: [] });
  expect(runOut(["drift", ...base]).code).toBe(1);
  expect(runOut(["sync-tokens", "--snapshot", e.snap, "--tokens", e.tokens]).code).toBe(1);
  wJson(e.snap, mkSnap([{ name: "--text", light: "#111111", dark: "#f5f2ec" }]));
  expect(runOut(["drift", ...base, "--json"]).code).toBe(1);
  expect(fs.readFileSync(e.tokens, "utf8")).toBe(SAMPLE_CSS);
});

test("CLI sync-tokens validates plan before write, preserves comments/url(), and flags missing dark", () => {
  const baseCss = `${SAMPLE_CSS}:root { --icon: url(data:image/png;base64,AAA); }\n`;
  const e = mkEnv(baseCss);
  for (const bad of ['"unclosed', "#111; --evil: 2", "not-a-color"]) {
    wJson(e.snap, mkSnap([{ name: "--text", light: bad, dark: "#f0ede6" }]));
    expect(runOut(["sync-tokens", "--snapshot", e.snap, "--tokens", e.tokens, "--write"]).code).toBe(1);
    expect(fs.readFileSync(e.tokens, "utf8")).toBe(baseCss);
  }
  wJson(
    e.snap,
    mkSnap([
      { name: "--bg-page", light: "#222222", dark: "#000000" },
      { name: "--border", light: "#19171433", dark: "#fffcf526" },
      { name: "--text", light: "#201e1c", dark: "#f0ede6" },
      { name: "--icon", light: "url(data:image/png;base64,BBB)" },
    ]),
  );
  const dry = runOut(["sync-tokens", "--snapshot", e.snap, "--tokens", e.tokens]);
  expect([dry.code, dry.out.includes("[skip_alias] light:--bg-page")]).toEqual([0, true]);
  expect(fs.readFileSync(e.tokens, "utf8")).toBe(baseCss);
  expect(runOut(["sync-tokens", "--snapshot", e.snap, "--tokens", e.tokens, "--write"]).code).toBe(0);
  const updated = fs.readFileSync(e.tokens, "utf8");
  expect(updated).toContain("--text: /* contrast baseline */ #201e1c;");
  expect(updated).toContain("--border: rgba(25, 23, 20, 0.2); /* keep inline comment */");
  expect(updated).toContain("--icon: url(data:image/png;base64,BBB);");
  const d = mkEnv(":root { --text: #111; }\n");
  wJson(d.snap, mkSnap([{ name: "--text", light: "#111", dark: "#eee" }]));
  const missingDark = runOut(["sync-tokens", "--snapshot", d.snap, "--tokens", d.tokens, "--write"]);
  expect([missingDark.code, missingDark.out.includes("[missing_dark_override]")]).toEqual([1, true]);
});

test("live manifest matches plugins/ui inventory and status rules; fixture checks unlinked state", () => {
  const manifest = JSON.parse(fs.readFileSync("design/doop-manifest.json", "utf8")) as DoopManifest;
  const dirs = fs
    .readdirSync("plugins/ui", { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
  expect([manifest.canvasId, manifest.components.map((c) => c.plugin).sort()]).toEqual([CANVAS, dirs]);
  const ids = manifest.components.flatMap((c) => (c.doopComponentId === null ? [] : [c.doopComponentId]));
  expect(new Set(ids).size).toBe(ids.length);
  for (const c of manifest.components) {
    expect(c.sourcePath).toBe(`plugins/ui/${c.plugin}`);
    if (c.status === "unlinked") expect(c.doopComponentId).toBeNull();
    if (c.status === "synced") expect(c.doopComponentId).not.toBeNull();
  }
  expect(
    buildDriftReport(SAMPLE_CSS, mkSnap([]), mkMan([mc("button", null, "unlinked")]), mkPlugins(["button"])).components
      .unlinkedPlugins,
  ).toEqual(["button"]);
});
