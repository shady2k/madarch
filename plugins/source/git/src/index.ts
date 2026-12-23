import { basename, resolve } from "node:path";
import {
  gitSource,
  type SourceCommit,
  type SourceProvider,
  type SourceSelection,
  type SourceSnapshot,
} from "@madarch/contract-source";
import type { Plugin } from "@madarch/plugin-api";

import { git } from "./git-io.ts";
import { readFiles } from "./blobs.ts";

async function readCommits(root: string, revision: string, signal: AbortSignal): Promise<readonly SourceCommit[]> {
  const output = (
    await git(root, ["log", "-n", "200", "--format=%x00%H%x09%aN%x09%aE", "--name-only", revision], signal)
  ).toString("utf8");
  return Object.freeze(
    output.split("\0").flatMap((block) => {
      const [header, ...paths] = block.split("\n");
      const [sha, name, email] = (header ?? "").split("\t");
      if (!sha || name === undefined || email === undefined) return [];
      return [Object.freeze({ sha, name: name || email, email, files: Object.freeze(paths.filter(Boolean)) })];
    }),
  );
}

async function optionalGit(root: string, args: readonly string[], signal: AbortSignal): Promise<string | null> {
  try {
    return (await git(root, args, signal)).toString("utf8").trim() || null;
  } catch {
    signal.throwIfAborted();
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
    manifest: { version: "0.1.0", id: gitSource.name, requires: [], provides: [gitSource] },
    setup(ctx) {
      const provider: SourceProvider = {
        async snapshot(selection: SourceSelection, signal: AbortSignal): Promise<SourceSnapshot> {
          const revision = selection.revision ?? "HEAD";
          const sha = await git(root, ["rev-parse", "--verify", "--end-of-options", `${revision}^{commit}`], signal);
          const commitSha = sha.toString("ascii").trim();
          const [files, commits, defaultBranch, rawUrl] = await Promise.all([
            readFiles(root, commitSha, selection, signal),
            selection.consumers && !selection.consumers.includes("repo") ? [] : readCommits(root, commitSha, signal),
            optionalGit(root, ["symbolic-ref", "--quiet", "--short", "HEAD"], signal),
            optionalGit(root, ["config", "--get", "remote.origin.url"], signal),
          ]);
          return Object.freeze({
            kind: "git",
            repository: basename(root),
            commitSha,
            files,
            commits,
            defaultBranch,
            url: repositoryUrl(rawUrl),
          });
        },
      };
      ctx.provide(gitSource, provider);
    },
  };
}
