import { createHash } from "node:crypto";
import { constants, closeSync, fstatSync, openSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { basename, resolve } from "node:path";
import {
  worktreeSource,
  includesSourcePath,
  type SourceFile,
  type SourceProvider,
  type SourceSelection,
  type SourceSnapshot,
} from "@madarch/contract-source";
import type { Plugin } from "@madarch/plugin-api";

const ignoredDirectories = new Set([".git", "node_modules", ".tmp", "vendor", "dist"]);

function readFile(path: string, relative: string): SourceFile {
  const descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!fstatSync(descriptor).isFile()) throw new Error("Worktree file changed while reading the snapshot");
    const bytes = readFileSync(descriptor);
    return Object.freeze({
      path: relative,
      content: bytes.toString("utf8"),
      bytes: bytes.byteLength,
      binary: bytes.subarray(0, 4096).includes(0),
      digest: createHash("sha256").update(bytes).digest("hex"),
    });
  } finally {
    closeSync(descriptor);
  }
}

function walk(directory: string, prefix: string, selection: SourceSelection, signal: AbortSignal): SourceFile[] {
  const descriptor = openSync(directory, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    const handle = `/proc/self/fd/${String(descriptor)}`;
    return readdirSync(handle, { withFileTypes: true }).flatMap((entry) => {
      signal.throwIfAborted();
      if (ignoredDirectories.has(entry.name)) return [];
      const path = `${handle}/${entry.name}`;
      const relative = `${prefix}${entry.name}`;
      if (entry.isDirectory()) return walk(path, `${relative}/`, selection, signal);
      return entry.isFile() && includesSourcePath(relative, selection) ? [readFile(path, relative)] : [];
    });
  } finally {
    closeSync(descriptor);
  }
}

export function createWorktreeSource(directory: string): Plugin {
  const root = resolve(directory);
  return {
    manifest: { version: "0.1.0", id: worktreeSource.name, requires: [], provides: [worktreeSource] },
    setup(ctx) {
      const provider: SourceProvider = {
        snapshot(selection: SourceSelection, signal: AbortSignal): Promise<SourceSnapshot> {
          signal.throwIfAborted();
          if (selection.revision !== undefined) throw new Error("A worktree preview has no commit revision");
          const files = walk(realpathSync(root), "", selection, signal).sort((a, b) => a.path.localeCompare(b.path));
          return Promise.resolve(
            Object.freeze({
              kind: "worktree",
              repository: basename(root),
              commitSha: null,
              files: Object.freeze(files),
            }),
          );
        },
      };
      ctx.provide(worktreeSource, provider);
    },
  };
}
