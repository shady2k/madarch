import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { FillEvidence, FillSource } from "@madarch/contract-fill";

export const sha256Hex = (value: string | Buffer): string => createHash("sha256").update(value).digest("hex");
export function makeEvidence(
  source: string,
  relPath: string,
  lineStart: number,
  lineEnd: number,
  commitSha: string,
  digest: string,
  verifiedAt: string,
): FillEvidence {
  return { source, path: relPath, lineStart, lineEnd, commitSha, digest, verifiedAt };
}

export interface AuthorCommit {
  readonly sha: string;
  readonly name: string;
  readonly email: string;
  readonly date: string;
  readonly files: readonly string[];
}

export interface RepoMeta {
  readonly root: string;
  readonly name: string;
  readonly isGit: boolean;
  readonly commitSha: string;
  readonly defaultBranch: string | null;
  readonly url: string | null;
  readonly files: readonly string[];
  readonly commits: readonly AuthorCommit[];
}

const SKIP_DIRS = new Set([".git", "node_modules", ".tmp", "vendor", "dist"]);
const COMMIT_MARK = "__MADARCH_COMMIT__";

function tryGit(root: string, args: readonly string[], maxBuffer = 16 * 1024 * 1024): string | null {
  try {
    return execFileSync("git", ["-C", root, ...args], {
      encoding: "utf8",
      maxBuffer,
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return null;
  }
}

const toPosix = (rel: string): string => rel.split(path.sep).join("/");
const hasSkippedSegment = (rel: string): boolean => rel.split("/").some((seg) => SKIP_DIRS.has(seg));

function matchGlob(value: string, pattern: string): boolean {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/\?/g, ".");
  return new RegExp(`^${escaped}$`).test(value);
}

function matchesPattern(rel: string, patterns: readonly string[]): boolean {
  return patterns.some((pat) => {
    const norm = pat.replace(/\/+$/, "");
    return rel === norm || rel.startsWith(`${norm}/`) || (norm.includes("*") && matchGlob(rel, norm));
  });
}

function keepPath(rel: string, include: readonly string[], exclude: readonly string[]): boolean {
  if (!rel || hasSkippedSegment(rel)) return false;
  if (exclude.length > 0 && matchesPattern(rel, exclude)) return false;
  return include.length === 0 || matchesPattern(rel, include);
}

function filterPaths(paths: readonly string[], source: FillSource): string[] {
  const include = source.include ?? [];
  const exclude = source.exclude ?? [];
  const norm = paths.map((raw) => toPosix(raw).replace(/^\.\//, "")).filter((r) => keepPath(r, include, exclude));
  return [...new Set(norm)].sort();
}

function walkDir(root: string, dir: string, out: string[]): void {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkDir(root, full, out);
    else if (entry.isFile()) out.push(toPosix(path.relative(root, full)));
  }
}

function listFiles(root: string, isGit: boolean, rev?: string): string[] {
  if (!isGit) {
    const walked: string[] = [];
    walkDir(root, root, walked);
    return walked;
  }
  const args = rev
    ? ["ls-tree", "-r", "-z", "--name-only", rev]
    : ["ls-files", "-z", "--cached", "--others", "--exclude-standard"];
  const raw = tryGit(root, args) ?? "";
  return raw
    .split("\0")
    .filter((item) => item.length > 0 && (rev !== undefined || fs.existsSync(path.join(root, item))));
}

function parseCommitBlock(block: string): AuthorCommit | null {
  const [header = "", ...rest] = block.split("\n").map((l) => l.trimEnd());
  const parts = header.split("\t");
  const [sha, email, date] = [parts[0] ?? "", parts[2] ?? "", parts[3] ?? ""];
  const name = parts[1] || email;
  return sha && name ? { sha, name, email, date, files: rest.filter(Boolean).map(toPosix) } : null;
}

function readGitCommits(root: string, rev: string, maxCommits: number): AuthorCommit[] {
  const fmt = `--format=${COMMIT_MARK}%n%H%x09%aN%x09%aE%x09%aI`;
  const raw = tryGit(root, ["log", fmt, "--name-only", "-n", String(maxCommits), rev]);
  if (!raw) return [];
  return raw
    .split(`${COMMIT_MARK}\n`)
    .slice(1)
    .flatMap((block) => {
      const parsed = parseCommitBlock(block);
      return parsed ? [parsed] : [];
    });
}

function readGitDetails(root: string, isGit: boolean, source: FillSource, maxCommits: number) {
  if (!isGit) return { defaultBranch: null, url: null, commits: [] as AuthorCommit[] };
  const branchRaw = tryGit(root, ["rev-parse", "--abbrev-ref", "HEAD"])?.trim();
  const defaultBranch = branchRaw && branchRaw !== "HEAD" ? branchRaw : null;
  const url = tryGit(root, ["config", "--get", "remote.origin.url"])?.trim() ?? null;
  return { defaultBranch, url, commits: readGitCommits(root, source.revision ?? "HEAD", maxCommits) };
}

export function readRepoMeta(source: FillSource, maxCommits: number): RepoMeta {
  const root = path.resolve(source.path);
  const name = source.repository ?? path.basename(root);
  const head = tryGit(root, ["rev-parse", "--verify", source.revision ?? "HEAD"])?.trim() ?? null;
  const isGit = head !== null;
  const details = readGitDetails(root, isGit, source, maxCommits);
  const files = filterPaths(listFiles(root, isGit, source.revision), source);
  return { root, name, isGit, commitSha: source.commitSha ?? head ?? "working-tree", files, ...details };
}

export function readRepoFile(meta: RepoMeta, rel: string, rev?: string): Buffer | null {
  if (meta.isGit && rev) {
    try {
      return execFileSync("git", ["-C", meta.root, "show", `${rev}:${rel}`], {
        maxBuffer: 8 * 1024 * 1024,
        stdio: ["ignore", "pipe", "ignore"],
      });
    } catch {
      return null;
    }
  }
  try {
    return fs.readFileSync(path.join(meta.root, rel));
  } catch {
    return null;
  }
}
