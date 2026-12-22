import { afterEach, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runCli, runCliAsync } from "../tools/doop-sync/run.ts";
import type { StorybookSyncPlan } from "../tools/doop-sync/storybook.ts";
import { buildStorybookSyncPlan } from "../tools/doop-sync/storybook.ts";
import type { ComponentStatus, DoopManifest, DoopSnapshot, ManifestComponent } from "../tools/doop-sync/types.ts";

const CANVAS = "2Mw4H2grE_";
const tempDirs: string[] = [];

const makeTempDir = (): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doop-sync-sb-"));
  tempDirs.push(dir);
  return dir;
};

const writeFile = (fullPath: string, content: string): void => {
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, content, "utf8");
};

const mc = (
  plugin: string,
  id: string | null,
  status: ComponentStatus,
  rev: string | null = null,
): ManifestComponent => ({
  plugin,
  doopComponentId: id,
  approvedRevision: rev,
  sourcePath: `plugins/ui/${plugin}`,
  status,
});

const mkFixture = (): { pluginsDir: string; manifest: DoopManifest; snapshot: DoopSnapshot } => {
  const pluginsDir = makeTempDir();
  writeFile(
    path.join(pluginsDir, "theme-default", "package.json"),
    JSON.stringify({ name: "@madarch/plugin-theme-default" }),
  );
  writeFile(path.join(pluginsDir, "theme-default", "src", "index.ts"), `export const x = { slot: "theme" };`);
  writeFile(path.join(pluginsDir, "no-story", "src", "index.ts"), `export const x = { componentId: "ui.no-story" };`);
  writeFile(path.join(pluginsDir, "unlinked", "stories", "Unlinked.stories.tsx"), `throw new Error("must not run");`);
  writeFile(path.join(pluginsDir, "unlinked", "stories", "ignored.stories.js"), `throw new Error("must not run");`);
  writeFile(path.join(pluginsDir, "draft-ok", "src", "Draft.stories.ts"), `export default {};`);
  writeFile(path.join(pluginsDir, "rev-bump", "src", "Bump.stories.mdx"), `# Bump`);
  writeFile(path.join(pluginsDir, "synced-ok", "src", "Synced.stories.tsx"), `export default {};`);
  const manifest: DoopManifest = {
    schemaVersion: 1,
    canvasId: CANVAS,
    components: [
      mc("theme-default", null, "unlinked"),
      mc("no-story", "c1", "draft", "1"),
      mc("unlinked", null, "unlinked"),
      mc("draft-ok", "c2", "draft", "2"),
      mc("rev-bump", "c3", "synced", "4"),
      mc("synced-ok", "c4", "synced", "7"),
    ],
  };
  const snapshot: DoopSnapshot = {
    canvasId: CANVAS,
    revision: "snap-1",
    tokens: [],
    components: [
      { id: "c1", name: "NoStory", revision: 1 },
      { id: "c2", name: "DraftOk", revision: 2 },
      { id: "c3", name: "RevBump", revision: 5 },
      { id: "c4", name: "SyncedOk", revision: 7 },
    ],
  };
  return { pluginsDir, manifest, snapshot };
};

afterEach(() => {
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop() ?? "", { recursive: true, force: true });
});

test("buildStorybookSyncPlan classifies all actions safely without executing stories", () => {
  const { pluginsDir, manifest, snapshot } = mkFixture();
  const plan = buildStorybookSyncPlan(pluginsDir, manifest, snapshot);
  expect(plan.mode).toBe("dry-run");
  expect(plan.writeAllowed).toBe(false);
  expect(plan.summary).toEqual({
    total: 6,
    withStories: 4,
    needsStories: 1,
    readyToLink: 1,
    readyToSync: 1,
    revisionChanged: 1,
    inSync: 1,
    skipped: 1,
  });
  const actions = Object.fromEntries(plan.components.map((c) => [c.plugin, c.action]));
  expect(actions).toEqual({
    "theme-default": "skip_non_component",
    "no-story": "needs_stories",
    unlinked: "ready_to_link",
    "draft-ok": "ready_to_sync",
    "rev-bump": "revision_changed",
    "synced-ok": "in_sync",
  });
  const unlinked = plan.components.find((c) => c.plugin === "unlinked");
  expect(unlinked?.storyFiles).toEqual(["stories/Unlinked.stories.tsx"]);
});

test("buildStorybookSyncPlan rejects escaping symlinks", () => {
  const { pluginsDir, manifest, snapshot } = mkFixture();
  const outside = makeTempDir();
  writeFile(path.join(outside, "Leak.stories.tsx"), "export default {};");
  fs.symlinkSync(path.join(outside, "Leak.stories.tsx"), path.join(pluginsDir, "draft-ok", "Leak.stories.tsx"));
  expect(() => buildStorybookSyncPlan(pluginsDir, manifest, snapshot)).toThrow("Symlink rejected");

  const escDir = makeTempDir();
  const badPlugins = makeTempDir();
  fs.symlinkSync(escDir, path.join(badPlugins, "escape"));
  expect(() =>
    buildStorybookSyncPlan(
      badPlugins,
      { schemaVersion: 1, canvasId: CANVAS, components: [mc("escape", null, "unlinked")] },
      snapshot,
    ),
  ).toThrow("Symlink rejected");
});

function writeCliFixture(): { base: string[]; snapshotPath: string; snapshot: DoopSnapshot } {
  const { pluginsDir, manifest, snapshot } = mkFixture();
  const tmp = makeTempDir();
  const manifestPath = path.join(tmp, "manifest.json");
  const snapshotPath = path.join(tmp, "snapshot.json");
  writeFile(manifestPath, JSON.stringify(manifest));
  writeFile(snapshotPath, JSON.stringify(snapshot));
  return {
    base: ["--snapshot", snapshotPath, "--manifest", manifestPath, "--plugins-dir", pluginsDir],
    snapshotPath,
    snapshot,
  };
}

test("CLI sync-storybook and sync_storybook emit dry-run output", async () => {
  const { base } = writeCliFixture();
  const out: string[] = [];
  const code = runCli(
    ["sync-storybook", ...base, "--dry-run", "--json"],
    (l) => out.push(l),
    () => undefined,
  );
  expect(code).toBe(0);
  expect((JSON.parse(out.join("\n")) as StorybookSyncPlan).writeAllowed).toBe(false);
  const aliasOut: string[] = [];
  expect(
    await runCliAsync(
      ["sync_storybook", ...base],
      (l) => aliasOut.push(l),
      () => undefined,
    ),
  ).toBe(0);
  expect(aliasOut.join("\n")).toContain("write_allowed=false");
});

test("CLI sync-storybook rejects --write, --url, and canvasId mismatch", () => {
  const { base, snapshotPath, snapshot } = writeCliFixture();
  expect(
    runCli(
      ["sync-storybook", ...base, "--write"],
      () => undefined,
      () => undefined,
    ),
  ).toBe(1);
  expect(
    runCli(
      ["sync-storybook", "--url", "https://doop.design"],
      () => undefined,
      () => undefined,
    ),
  ).toBe(1);
  writeFile(snapshotPath, JSON.stringify({ ...snapshot, canvasId: "OTHER" }));
  expect(
    runCli(
      ["sync-storybook", ...base],
      () => undefined,
      () => undefined,
    ),
  ).toBe(1);
});

test("CLI sync-storybook produces deterministic dry-run plan for committed plugins/ui", () => {
  const out: string[] = [];
  const code = runCli(
    ["sync-storybook", "--snapshot", "design/doop-snapshot.json", "--json"],
    (l) => out.push(l),
    () => undefined,
  );
  expect(code).toBe(0);
  const plan = JSON.parse(out.join("\n")) as StorybookSyncPlan;
  expect(plan.mode).toBe("dry-run");
  expect(plan.writeAllowed).toBe(false);
  expect(plan.summary.total).toBe(34);
  expect(plan.summary.skipped).toBe(1);
  expect(plan.summary.needsStories).toBe(33);
  expect(plan.components.find((c) => c.plugin === "theme-default")?.action).toBe("skip_non_component");
});
