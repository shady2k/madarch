import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { FillEvidence, FillSource } from "@madarch/contract-fill";

const SKIP_DIRS = new Set([".git", "node_modules", ".tmp", "vendor", "dist"]);
const MD_EXT_RE = /\.(md|mdx)$/i;

export interface MarkdownFile {
  readonly path: string;
  readonly content: string;
  readonly digest: string;
  readonly lines: number;
}

export interface MarkdownRepo {
  readonly sourceName: string;
  readonly commitSha: string;
  readonly files: readonly MarkdownFile[];
}

const sha256Hex = (value: string): string => createHash("sha256").update(value).digest("hex");
export const entityId = (prefix: string, key: readonly unknown[]): string =>
  `${prefix}-${sha256Hex(JSON.stringify(key))}`;
export const edgeId = (rel: string, fromId: string, toId: string): string =>
  `rel-${sha256Hex(JSON.stringify([rel, fromId, toId]))}`;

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

function tryGit(root: string, args: readonly string[]): string | null {
  try {
    return execFileSync("git", ["-C", root, ...args], {
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return null;
  }
}

const toPosix = (rel: string): string => rel.split(path.sep).join("/");

function matchesPattern(rel: string, patterns: readonly string[]): boolean {
  return patterns.some((pat) => {
    const norm = pat.replace(/\/+$/, "");
    if (rel === norm || rel.startsWith(`${norm}/`)) return true;
    if (!norm.includes("*")) return false;
    const escaped = norm
      .replace(/[.+^${}()|[\]\\]/g, "\\$&")
      .replace(/\*/g, ".*")
      .replace(/\?/g, ".");
    return new RegExp(`^${escaped}$`).test(rel);
  });
}

function walkDir(root: string, dir: string, out: string[]): void {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkDir(root, full, out);
    else if (entry.isFile()) out.push(toPosix(path.relative(root, full)));
  }
}

function collectCandidates(root: string, isGit: boolean, rev?: string): string[] {
  if (isGit) {
    const args = rev
      ? ["ls-tree", "-r", "-z", "--name-only", rev]
      : ["ls-files", "-z", "--cached", "--others", "--exclude-standard"];
    const raw = tryGit(root, args);
    if (raw !== null) return raw.split("\0").filter(Boolean);
  }
  const walked: string[] = [];
  walkDir(root, root, walked);
  return walked;
}

function keepMarkdown(rel: string, source: FillSource): boolean {
  if (!MD_EXT_RE.test(rel) || rel.split("/").some((s) => SKIP_DIRS.has(s))) return false;
  const exclude = source.exclude ?? [];
  if (exclude.length > 0 && matchesPattern(rel, exclude)) return false;
  const include = source.include ?? [];
  return include.length === 0 || matchesPattern(rel, include);
}

function readText(root: string, rel: string, isGit: boolean, rev?: string): string | null {
  if (isGit && rev) return tryGit(root, ["show", `${rev}:${rel}`]);
  try {
    return fs.readFileSync(path.join(root, rel), "utf8");
  } catch {
    return null;
  }
}

function readRepoHead(root: string, rev?: string): string | null {
  return tryGit(root, ["rev-parse", "--verify", rev ?? "HEAD"])?.trim() ?? null;
}

export function readMarkdownRepo(source: FillSource, signal: AbortSignal): MarkdownRepo {
  const root = path.resolve(source.path);
  const head = readRepoHead(root, source.revision);
  const isGit = head !== null;
  const paths = new Set(
    collectCandidates(root, isGit, source.revision)
      .map((item) => toPosix(item).replace(/^\.\//, ""))
      .filter((rel) => keepMarkdown(rel, source)),
  );
  const files: MarkdownFile[] = [];
  for (const rel of [...paths].sort()) {
    signal.throwIfAborted();
    const content = readText(root, rel, isGit, source.revision);
    if (content !== null)
      files.push({ path: rel, content, digest: sha256Hex(content), lines: content.split("\n").length });
  }
  return {
    sourceName: source.repository ?? path.basename(root),
    commitSha: source.commitSha ?? head ?? "working-tree",
    files,
  };
}
