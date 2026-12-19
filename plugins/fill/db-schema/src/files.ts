import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { FillEvidence, FillSource } from "@madarch/contract-fill";

const SKIP_DIRS = new Set([".git", "node_modules", ".tmp", "vendor", "dist", "gates", "tests"]);
const SCHEMA_EXT_RE = /\.(sql|ts|tsx|mts|cts|js|mjs|cjs)$/i;
const TEST_FILE_RE = /\.(test|spec|fixtures)\.[cm]?[jt]sx?$/i;

export interface SchemaFile {
  readonly path: string;
  readonly content: string;
  readonly digest: string;
  readonly isSql: boolean;
}

export interface SchemaRepo {
  readonly sourceName: string;
  readonly commitSha: string;
  readonly files: readonly SchemaFile[];
}

export const sha256Hex = (value: string): string => createHash("sha256").update(value).digest("hex");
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

function passesIncludeExclude(rel: string, source: FillSource): boolean {
  const exclude = source.exclude ?? [];
  if (exclude.length > 0 && matchesPattern(rel, exclude)) return false;
  const include = source.include ?? [];
  return include.length === 0 || matchesPattern(rel, include);
}

function isIncluded(rel: string, source: FillSource): boolean {
  const eligible = SCHEMA_EXT_RE.test(rel) && !TEST_FILE_RE.test(rel) && !rel.split("/").some((s) => SKIP_DIRS.has(s));
  return eligible && passesIncludeExclude(rel, source);
}

function listSchemaPaths(root: string, isGit: boolean, source: FillSource): string[] {
  const args = source.revision
    ? ["ls-tree", "-r", "-z", "--name-only", source.revision]
    : ["ls-files", "-z", "--cached", "--others", "--exclude-standard"];
  const raw = isGit ? tryGit(root, args) : null;
  const candidates = raw !== null ? raw.split("\0").filter(Boolean) : [];
  if (raw === null) walkDir(root, root, candidates);
  return [
    ...new Set(candidates.map((item) => toPosix(item).replace(/^\.\//, "")).filter((r) => isIncluded(r, source))),
  ].sort();
}

function readText(root: string, rel: string, isGit: boolean, rev?: string): string | null {
  if (isGit && rev) return tryGit(root, ["show", `${rev}:${rel}`]);
  try {
    return fs.readFileSync(path.join(root, rel), "utf8");
  } catch {
    return null;
  }
}

const readHead = (root: string, rev?: string): string | null =>
  tryGit(root, ["rev-parse", "--verify", rev ?? "HEAD"])?.trim() ?? null;

export function readSchemaRepo(source: FillSource, signal: AbortSignal): SchemaRepo {
  const root = path.resolve(source.path);
  const head = readHead(root, source.revision);
  const isGit = head !== null;
  const files: SchemaFile[] = [];
  for (const rel of listSchemaPaths(root, isGit, source)) {
    signal.throwIfAborted();
    const content = readText(root, rel, isGit, source.revision);
    if (content !== null) files.push({ path: rel, content, digest: sha256Hex(content), isSql: /\.sql$/i.test(rel) });
  }
  return {
    sourceName: source.repository ?? path.basename(root),
    commitSha: source.commitSha ?? head ?? "working-tree",
    files,
  };
}
