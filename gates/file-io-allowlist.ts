const exact = (...files: string[]): ReadonlySet<string> => new Set(files);

const FS_OWNERS: ReadonlySet<string> = exact(
  "apps/madarch/src/cli-profile.ts",
  "apps/madarch/src/telemetry.ts",
  "plugins/renderer/archify/src/engine.ts",
  "plugins/renderer/archify/src/vendor.ts",
  "plugins/source/worktree/src/index.ts",
  "plugins/storage/marketplace/src/index.ts",
  "plugins/storage/workspace/src/lock.ts",
  "plugins/storage/workspace/src/state.ts",
);

const BUN_OWNERS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  [
    "file",
    exact(
      "apps/madarch/src/cli-profile.ts",
      "apps/madarch/src/web-input-stamp.ts",
      "plugins/interface/web/src/locale-overlay.ts",
      "plugins/ui/theme-default/src/index.ts",
    ),
  ],
  ["write", exact()],
  ["spawn", exact()],
  ["spawnSync", exact("apps/madarch/src/build-info-macro.ts", "apps/madarch/src/ui-bundle-macro.ts")],
  [
    "build",
    exact(
      "plugins/interface/web/src/build-prebuilt.ts",
      "plugins/interface/web/src/bundle-store.ts",
      "plugins/interface/web/src/platform-assets.ts",
    ),
  ],
  ["serve", exact("plugins/interface/web/src/index.ts")],
  ["Glob", exact()],
]);

export const BUN_IO: ReadonlySet<string> = new Set(BUN_OWNERS.keys());
export const fsAllowed = (file: string): boolean => FS_OWNERS.has(file);
export const bunAllowed = (file: string, method: string): boolean => BUN_OWNERS.get(method)?.has(file) ?? false;
