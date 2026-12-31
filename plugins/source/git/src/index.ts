import { basename, resolve } from "node:path";
import {
  gitSource,
  includesSourcePath,
  type SourceCommit,
  type SourceConnector,
  type SourceSelection,
  type SourceSnapshot,
} from "@madarch/contract-source";
import type { Plugin } from "@madarch/plugin-api";

import { git } from "./git-io.ts";
import { readFiles } from "./blobs.ts";
import { gitConnection, type GitConnectionOptions } from "./connection.ts";

function splitCommitLine(line: string): { readonly status: string; readonly filePath: string } {
  const tab = line.indexOf("\t");
  if (tab < 0) return { status: "", filePath: line };
  return { status: line.slice(0, tab), filePath: line.slice(tab + 1) };
}

function parseCommitPaths(
  paths: readonly string[],
  selection: SourceSelection,
): { files: readonly string[]; deletedFiles: readonly string[] } {
  const files: string[] = [];
  const deletedFiles: string[] = [];
  for (const line of paths) {
    if (!line) continue;
    const { status, filePath } = splitCommitLine(line);
    if (!filePath || !includesSourcePath(filePath, selection)) continue;
    if (selection.exactPath !== undefined && filePath !== selection.exactPath) continue;
    files.push(filePath);
    if (status.startsWith("D")) deletedFiles.push(filePath);
  }
  return { files: Object.freeze(files), deletedFiles: Object.freeze(deletedFiles) };
}

function commitHeader(block: string) {
  const [header, ...paths] = block.split("\n");
  const [sha, name, email, authorDate, ...subjectParts] = (header ?? "").split("\t");
  return { sha, name, email, authorDate, subject: subjectParts.join("\t"), paths };
}

function commitRecord(data: {
  sha: string;
  name: string;
  email: string;
  files: readonly string[];
  deletedFiles: readonly string[];
  authorDate: string | undefined;
  subject: string;
}): SourceCommit {
  const commit: {
    sha: string;
    name: string;
    email: string;
    files: readonly string[];
    deletedFiles?: readonly string[];
    authorDate?: string;
    subject?: string;
  } = { sha: data.sha, name: data.name || data.email, email: data.email, files: data.files };
  if (data.deletedFiles.length > 0) commit.deletedFiles = data.deletedFiles;
  if (data.authorDate) commit.authorDate = data.authorDate;
  if (data.subject) commit.subject = data.subject;
  return Object.freeze(commit);
}

function parseCommitBlock(block: string, selection: SourceSelection, filtered: boolean): readonly SourceCommit[] {
  const { sha, name, email, authorDate, subject, paths } = commitHeader(block);
  if (!sha || name === undefined || email === undefined) return [];
  const { files, deletedFiles } = parseCommitPaths(paths, selection);
  if (filtered && files.length === 0) return [];
  return [commitRecord({ sha, name, email, files, deletedFiles, authorDate, subject })];
}

async function readCommits(
  root: string,
  revision: string,
  selection: SourceSelection,
  signal: AbortSignal,
): Promise<readonly SourceCommit[]> {
  const output = (
    await git(
      root,
      ["log", "-n", "200", "--no-renames", "--format=%x00%H%x09%aN%x09%aE%x09%aI%x09%s", "--name-status", revision],
      signal,
    )
  ).toString("utf8");
  const filtered = Boolean(selection.include?.length || selection.exclude?.length || selection.exactPath !== undefined);
  return Object.freeze(output.split("\0").flatMap((block) => parseCommitBlock(block, selection, filtered)));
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

async function snapshot(root: string, selection: SourceSelection, signal: AbortSignal): Promise<SourceSnapshot> {
  const commitSha = await commit(root, selection.revision ?? "HEAD", signal);
  const [files, commits, info] = await Promise.all([
    readFiles(root, commitSha, selection, signal),
    selection.consumers && !selection.consumers.includes("repo") ? [] : readCommits(root, commitSha, selection, signal),
    metadata(root, commitSha, signal),
  ]);
  return Object.freeze({
    kind: "git",
    repository: basename(root),
    commitSha,
    files,
    commits,
    defaultBranch: info.branch,
    url: info.url,
  });
}
async function commit(root: string, revision: string, signal: AbortSignal) {
  return (await git(root, ["rev-parse", "--verify", "--end-of-options", `${revision}^{commit}`], signal))
    .toString("ascii")
    .trim();
}
async function metadata(root: string, sha: string, signal: AbortSignal) {
  const [branch, url] = await Promise.all([
    optionalGit(root, ["symbolic-ref", "--quiet", "--short", "HEAD"], signal),
    optionalGit(root, ["config", "--get", "remote.origin.url"], signal),
  ]);
  return { title: basename(root), commit: sha, branch, url: repositoryUrl(url) };
}
export function createGitSource(directory?: string, options: GitConnectionOptions = {}): Plugin {
  const connection = gitConnection(options);
  return {
    manifest: { version: "0.1.0", id: gitSource.name, requires: [], provides: [gitSource] },
    setup(ctx) {
      const provider: SourceConnector = {
        type: {
          title: { en: "Git repository", ru: "Git-репозиторий" },
          field: { en: "Repository path or HTTPS/SSH URL", ru: "Путь к репозиторию или HTTPS-/SSH-адрес" },
        },
        supportsRevision: true,
        supportsRemote: true,
        snapshot(selection, signal) {
          if (!directory) throw new Error("No configured Git source");
          return snapshot(resolve(directory), selection, signal);
        },
        async previewLocal(location, signal) {
          const root = await connection.prepareLocal(location, signal);
          return metadata(root, await commit(root, "HEAD", signal), signal);
        },
        async inspect(location, cache, signal, branch) {
          const root = await connection.prepare(location, cache, signal, true);
          const info = await metadata(root, await commit(root, branch ?? "HEAD", signal), signal);
          return { ...info, ...(branch ? { branch } : {}), title: connection.title(location, root) };
        },
        async snapshotAt(location, cache, selection, signal) {
          const root = await connection.prepare(location, cache, signal, false, !selection.cachedOnly);
          const result = await snapshot(root, selection, signal);
          return { ...result, repository: connection.title(location, root) };
        },
        remove: connection.remove,
      };
      ctx.provide(gitSource, provider);
    },
  };
}

export { localSourceFolders, localSourcePolicy } from "./connection.ts";
