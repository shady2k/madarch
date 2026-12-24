import { PublicOperationError } from "@madarch/contract-operations";
import { createHash } from "node:crypto";
import { constants, closeSync, fstatSync, openSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { basename, resolve } from "node:path";
import {
  worktreeSource,
  includesSourcePath,
  type SourceFile,
  type SourceConnector,
  sourcePathForConsumer,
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
      return entry.isFile() &&
        includesSourcePath(relative, selection) &&
        (!selection.consumers || selection.consumers.some((consumer) => sourcePathForConsumer(relative, consumer)))
        ? [readFile(path, relative)]
        : [];
    });
  } finally {
    closeSync(descriptor);
  }
}

function snapshot(root: string, selection: SourceSelection, signal: AbortSignal): SourceSnapshot {
  signal.throwIfAborted();
  if (selection.revision !== undefined) throw new Error("A folder has no commit revision");
  const files = walk(root, "", selection, signal).sort((a, b) => a.path.localeCompare(b.path));
  return Object.freeze({ kind: "worktree", repository: basename(root), commitSha: null, files: Object.freeze(files) });
}

export function createWorktreeSource(directory?: string, localPath?: (path: string) => Promise<string>): Plugin {
  const checked = async (location: string) => {
    if (!localPath) throw new PublicOperationError("source_roots_unconfigured");
    return localPath(location);
  };
  return {
    manifest: { version: "0.1.0", id: worktreeSource.name, requires: [], provides: [worktreeSource] },
    setup(ctx) {
      const provider: SourceConnector = {
        type: {
          title: { en: "Local folder", ru: "Локальная папка" },
          field: { en: "Folder path", ru: "Путь к папке" },
        },
        snapshot(selection, signal) {
          if (!directory) throw new Error("No configured local folder");
          return Promise.resolve(snapshot(realpathSync(resolve(directory)), selection, signal));
        },
        inspect: inspection(checked),
        async snapshotAt(location, _cache, selection, signal) {
          return snapshot(await checked(location), selection, signal);
        },
        remove: () => Promise.resolve(),
      };
      ctx.provide(worktreeSource, provider);
    },
  };
}

function inspection(checked: (location: string) => Promise<string>): SourceConnector["inspect"] {
  return async (location, _cache, signal) => {
    const root = await checked(location);
    signal.throwIfAborted();
    const entries = readdirSync(root, { withFileTypes: true });
    if (entries.some((entry) => entry.name === ".git")) return { title: basename(root), redirectType: "source.git" };
    const alternatives = entries
      .filter((entry) => entry.isDirectory() && !ignoredDirectories.has(entry.name))
      .filter((entry) => {
        signal.throwIfAborted();
        try {
          return readdirSync(resolve(root, entry.name)).includes(".git");
        } catch {
          return false;
        }
      })
      .map((entry) => entry.name)
      .sort();
    return { title: basename(root), alternatives };
  };
}
