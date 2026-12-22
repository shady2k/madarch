import { afterEach, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { normalizeRevision } from "../tools/doop-sync/revisions.ts";
import { runCli } from "../tools/doop-sync/run.ts";
import { scanPluginDir } from "../tools/doop-sync/storybook-scan.ts";
import type { StorybookComponentPlan, StorybookPlanAction, StorybookSyncPlan } from "../tools/doop-sync/storybook.ts";
import { buildStorybookSyncPlan } from "../tools/doop-sync/storybook.ts";
import type { DoopManifest, DoopSnapshot, ManifestComponent } from "../tools/doop-sync/types.ts";
import { loadManifest, loadSnapshot } from "../tools/doop-sync/types.ts";

const CANVAS = "2Mw4H2grE_";
const tempDirs: string[] = [];

const makeTempDir = (): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doop-sync-sb-edge-"));
  tempDirs.push(dir);
  return dir;
};

const writeFile = (fullPath: string, content: string): void => {
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, content, "utf8");
};

const expectedLinked = (entry: ManifestComponent, revs: ReadonlyMap<string, string | null>): StorybookPlanAction => {
  const snapRev = revs.get(entry.doopComponentId ?? "");
  if (snapRev === undefined) return "missing_in_snapshot";
  if (snapRev === null) return "missing_revision";
  const approved = normalizeRevision(entry.approvedRevision);
  if (approved === snapRev) return entry.status === "synced" ? "in_sync" : "ready_to_sync";
  return approved === null ? "ready_to_sync" : "revision_changed";
};

const expectedAction = (
  item: StorybookComponentPlan,
  entry: ManifestComponent | undefined,
  revs: ReadonlyMap<string, string | null>,
): StorybookPlanAction => {
  if (item.slot === "theme") return "skip_non_component";
  if (item.storyFiles.length === 0) return "needs_stories";
  if (!entry || entry.doopComponentId === null) return "ready_to_link";
  return expectedLinked(entry, revs);
};

function assertRealPlanInvariants(plan: StorybookSyncPlan, manifest: DoopManifest, snapshot: DoopSnapshot): void {
  const s = plan.summary;
  const totalBuckets =
    s.needsStories +
    s.readyToLink +
    s.readyToSync +
    s.revisionChanged +
    s.inSync +
    s.missingInSnapshot +
    s.missingRevision +
    s.skipped;
  expect({ mode: plan.mode, writeAllowed: plan.writeAllowed, canvasId: plan.canvasId }).toEqual({
    mode: "dry-run",
    writeAllowed: false,
    canvasId: manifest.canvasId,
  });
  expect(s.total).toBe(plan.components.length);
  expect(totalBuckets).toBe(s.total);
  expect(s.withStories).toBe(plan.components.filter((c) => c.storyFiles.length > 0).length);
  expect([s.missingInSnapshot, s.missingRevision]).toEqual([0, 0]);
  const diskDirs = fs
    .readdirSync("plugins/ui", { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name);
  expect(plan.components.map((c) => c.plugin)).toEqual(
    [...new Set([...manifest.components.map((c) => c.plugin), ...diskDirs])].sort(),
  );
  const byPlugin = new Map(manifest.components.map((e) => [e.plugin, e]));
  const revs = new Map(snapshot.components.map((c) => [c.id, normalizeRevision(c.revision)]));
  for (const item of plan.components) {
    expect(item.action).toBe(expectedAction(item, byPlugin.get(item.plugin), revs));
    expect(fs.statSync(item.sourcePath).isDirectory()).toBe(true);
  }
}

function writeDiagFixture(): string[] {
  const pluginsDir = makeTempDir();
  const tmp = makeTempDir();
  writeFile(path.join(pluginsDir, "gone", "src", "Gone.stories.tsx"), `export default {};`);
  writeFile(path.join(pluginsDir, "norev", "src", "NoRev.stories.tsx"), `export default {};`);
  const manifest: DoopManifest = {
    schemaVersion: 1,
    canvasId: CANVAS,
    components: [
      {
        plugin: "gone",
        doopComponentId: "c-gone",
        approvedRevision: "3",
        sourcePath: "plugins/ui/gone",
        status: "synced",
      },
      {
        plugin: "norev",
        doopComponentId: "c-norev",
        approvedRevision: "4",
        sourcePath: "plugins/ui/norev",
        status: "draft",
      },
    ],
  };
  const snapshot: DoopSnapshot = {
    canvasId: CANVAS,
    revision: "snap-1",
    tokens: [],
    components: [{ id: "c-norev", name: "NoRev", revision: null }],
  };
  const manifestPath = path.join(tmp, "manifest.json");
  const snapshotPath = path.join(tmp, "snapshot.json");
  writeFile(manifestPath, JSON.stringify(manifest));
  writeFile(snapshotPath, JSON.stringify(snapshot));
  return ["--snapshot", snapshotPath, "--manifest", manifestPath, "--plugins-dir", pluginsDir];
}

afterEach(() => {
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop() ?? "", { recursive: true, force: true });
});

test("scanPluginDir parses uiPlugin via AST and ignores comments, strings, and unrelated objects", () => {
  const pluginsDir = makeTempDir();
  writeFile(
    path.join(pluginsDir, "theme-tricky", "src", "index.ts"),
    [
      `import { type UiToken, uiPlugin } from "@madarch/contract-ui";`,
      `// slot: "component"`,
      `/* componentId: "ui.stale" uiPlugin(tok, { slot: "component", componentId: "ui.commented" }); */`,
      `const note = 'slot: "component", componentId: "ui.string"';`,
      `const legacy = { slot: "component", componentId: "ui.unrelated" };`,
      `export const tok: UiToken = { name: "ui.theme", version: "1.0.0" };`,
      `export const create = () => uiPlugin(tok, ({ slot: "theme" as const, nested: { componentId: "ui.nested" } }));`,
    ].join("\n"),
  );
  const meta = scanPluginDir(pluginsDir, "theme-tricky");
  expect(meta.slot).toBe("theme");
  expect(meta.componentIds).toEqual([]);
});

test("scanPluginDir supports aliased and namespace uiPlugin imports and rejects non-contract calls", () => {
  const pluginsDir = makeTempDir();
  writeFile(
    path.join(pluginsDir, "aliased", "src", "index.ts"),
    [
      `import { uiPlugin as reg } from "@madarch/contract-ui";`,
      `// componentId: "ui.old"`,
      `export const create = () => reg(t, { "slot": "component", componentId: "ui.aliased" as const } satisfies object);`,
    ].join("\n"),
  );
  writeFile(
    path.join(pluginsDir, "namespaced", "src", "index.ts"),
    [
      `import * as cui from "@madarch/contract-ui";`,
      `export const create = () => cui.uiPlugin(t, { slot: "component", componentId: "ui.ns" });`,
    ].join("\n"),
  );
  writeFile(
    path.join(pluginsDir, "shadow-import", "src", "index.ts"),
    [
      `import { uiPlugin } from "./local";`,
      `export const create = () => uiPlugin(t, { slot: "theme", componentId: "ui.fake" });`,
    ].join("\n"),
  );
  expect(scanPluginDir(pluginsDir, "aliased")).toMatchObject({ slot: "component", componentIds: ["ui.aliased"] });
  expect(scanPluginDir(pluginsDir, "namespaced")).toMatchObject({ slot: "component", componentIds: ["ui.ns"] });
  expect(scanPluginDir(pluginsDir, "shadow-import")).toMatchObject({ slot: null, componentIds: [] });
});

test("buildStorybookSyncPlan and CLI diagnose missing snapshot target and missing revision", () => {
  const base = writeDiagFixture();
  const jsonOut: string[] = [];
  expect(
    runCli(
      ["sync-storybook", ...base, "--json"],
      (l) => jsonOut.push(l),
      () => undefined,
    ),
  ).toBe(1);
  const plan = JSON.parse(jsonOut.join("\n")) as StorybookSyncPlan;
  expect(plan.summary.missingInSnapshot).toBe(1);
  expect(plan.summary.missingRevision).toBe(1);
  expect(Object.fromEntries(plan.components.map((c) => [c.plugin, c.action]))).toEqual({
    gone: "missing_in_snapshot",
    norev: "missing_revision",
  });
  expect(plan.components.every((c) => c.snapshotRevision === null)).toBe(true);

  const textOut: string[] = [];
  expect(
    runCli(
      ["sync-storybook", ...base],
      (l) => textOut.push(l),
      () => undefined,
    ),
  ).toBe(1);
  const text = textOut.join("\n");
  expect(text).toContain("missing_in_snapshot=1 missing_revision=1");
  expect(text).toContain("[missing_in_snapshot] gone");
  expect(text).toContain("[missing_revision] norev");
});

test("buildStorybookSyncPlan emits actual sourcePath for unlisted plugins outside plugins/ui", () => {
  const pluginsDir = makeTempDir();
  writeFile(path.join(pluginsDir, "extra", "src", "Extra.stories.tsx"), `export default {};`);
  const manifest: DoopManifest = { schemaVersion: 1, canvasId: CANVAS, components: [] };
  const snapshot: DoopSnapshot = { canvasId: CANVAS, revision: "snap-1", tokens: [], components: [] };
  const absPlan = buildStorybookSyncPlan(pluginsDir, manifest, snapshot);
  expect(absPlan.components[0]?.sourcePath).toBe(path.join(pluginsDir, "extra"));
  expect(fs.statSync(absPlan.components[0]?.sourcePath ?? "").isDirectory()).toBe(true);

  const relDir = path.relative(process.cwd(), pluginsDir);
  const relPlan = buildStorybookSyncPlan(relDir, manifest, snapshot);
  expect(relPlan.components[0]?.sourcePath).toBe(
    path.posix.normalize(path.join(relDir, "extra").replaceAll("\\", "/")),
  );
  expect(relPlan.components[0]?.sourcePath).not.toBe("plugins/ui/extra");
});

test("CLI sync-storybook preserves dry-run invariants on committed plugins/ui", () => {
  const manifest = loadManifest("design/doop-manifest.json");
  const snapshot = loadSnapshot("design/doop-snapshot.json", { requireTokens: false, requireComponents: true });
  const run = (): string => {
    const out: string[] = [];
    expect(
      runCli(
        ["sync-storybook", "--snapshot", "design/doop-snapshot.json", "--json"],
        (l) => out.push(l),
        () => undefined,
      ),
    ).toBe(0);
    return out.join("\n");
  };
  const first = run();
  expect(run()).toBe(first);
  assertRealPlanInvariants(JSON.parse(first) as StorybookSyncPlan, manifest, snapshot);
});
