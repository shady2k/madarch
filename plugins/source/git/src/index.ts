import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { basename, resolve } from "node:path";
import {
  gitSource,
  includesSourcePath,
  type SourceCommit,
  type SourceFile,
  type SourceProvider,
  type SourceSelection,
  type SourceSnapshot,
} from "@madarch/contract-source";
import type { Plugin } from "@madarch/plugin-api";

function git(root: string, args: readonly string[], input?: string): Buffer {
  return execFileSync("git", ["--no-replace-objects", "-c", "safe.directory=" + root, "-C", root, ...args], {
    env: { PATH: "/usr/bin:/bin", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_NO_LAZY_FETCH: "1" },
    maxBuffer: 64 * 1024 * 1024,
    timeout: 15_000,
    input,
    stdio: ["pipe", "pipe", "ignore"],
  });
}

function readFiles(
  root: string,
  commitSha: string,
  selection: SourceSelection,
  signal: AbortSignal,
): readonly SourceFile[] {
  const entries = git(root, ["ls-tree", "-rz", commitSha]).toString("utf8").split("\0");
  const blobs = entries.flatMap((entry) => {
    const match = /^100(?:644|755) blob ([0-9a-f]+)\t([^]+)$/.exec(entry);
    return match?.[1] && match[2] && includesSourcePath(match[2], selection) ? [{ oid: match[1], path: match[2] }] : [];
  });
  if (blobs.length === 0) return Object.freeze([]);
  signal.throwIfAborted();
  const data = git(root, ["cat-file", "--batch"], blobs.map(({ oid }) => `${oid}\n`).join(""));
  let offset = 0;
  return Object.freeze(
    blobs.map(({ oid, path }) => {
      signal.throwIfAborted();
      const end = data.indexOf(10, offset);
      const header = end >= 0 ? data.toString("ascii", offset, end) : "";
      const [object, type, size] = header.split(" ");
      const length = Number(size);
      const next = end + 1 + length;
      if (object !== oid || type !== "blob" || !Number.isSafeInteger(length) || length < 0 || data[next] !== 10)
        throw new Error("Invalid Git blob snapshot");
      const bytes = data.subarray(end + 1, next);
      offset = next + 1;
      return Object.freeze({
        path,
        content: bytes.toString("utf8"),
        bytes: bytes.byteLength,
        binary: bytes.subarray(0, 4096).includes(0),
        digest: createHash("sha256").update(bytes).digest("hex"),
      });
    }),
  );
}

function readCommits(root: string, revision: string): readonly SourceCommit[] {
  const output = git(root, ["log", "-n", "200", "--format=%x00%H%x09%aN%x09%aE", "--name-only", revision]).toString(
    "utf8",
  );
  return Object.freeze(
    output.split("\0").flatMap((block) => {
      const [header, ...paths] = block.split("\n");
      const [sha, name, email] = (header ?? "").split("\t");
      if (!sha || name === undefined || email === undefined) return [];
      return [Object.freeze({ sha, name: name || email, email, files: Object.freeze(paths.filter(Boolean)) })];
    }),
  );
}

function optionalGit(root: string, args: readonly string[]): string | null {
  try {
    return git(root, args).toString("utf8").trim() || null;
  } catch {
    return null;
  }
}
function repositoryUrl(raw: string | null): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (!["https:", "http:", "ssh:", "git:"].includes(url.protocol)) return null;
    url.username = "";
    url.password = "";
    url.search = "";
    url.hash = "";
    return url.href;
  } catch {
    const scp = /^(?:[^@/]+@)?([A-Za-z0-9.-]+):([^?#]+)$/.exec(raw);
    const [, host, path] = scp ?? [];
    return host && path ? `ssh://${host}/${path}` : null;
  }
}

export function createGitSource(directory: string): Plugin {
  const root = resolve(directory);
  return {
    manifest: { id: gitSource.name, requires: [], provides: [gitSource.name] },
    setup(ctx) {
      const provider: SourceProvider = {
        snapshot(selection: SourceSelection, signal: AbortSignal): Promise<SourceSnapshot> {
          signal.throwIfAborted();
          const revision = selection.revision ?? "HEAD";
          const commitSha = git(root, ["rev-parse", "--verify", "--end-of-options", `${revision}^{commit}`])
            .toString("ascii")
            .trim();
          return Promise.resolve(
            Object.freeze({
              kind: "git",
              repository: basename(root),
              commitSha,
              files: readFiles(root, commitSha, selection, signal),
              commits: readCommits(root, commitSha),
              defaultBranch: optionalGit(root, ["symbolic-ref", "--quiet", "--short", "HEAD"]),
              url: repositoryUrl(optionalGit(root, ["config", "--get", "remote.origin.url"])),
            }),
          );
        },
      };
      ctx.provide(gitSource, provider);
    },
  };
}
