import type { FillEvidence, FillFactBatch } from "@madarch/contract-fill";
import { addAuthors, addCodeContents, addEdge, addNode, evFor, type BuildCtx } from "./code.ts";
import { entityId, readRepoFile, sha256Hex, type RepoMeta } from "./git.ts";
import { languageOf } from "./resolve.ts";
import { isCodeFile } from "./symbols.ts";

const PRODUCER_ID = "repo";

function parentDirOf(rel: string): string {
  const slash = rel.lastIndexOf("/");
  return slash >= 0 ? rel.slice(0, slash) : "";
}

function collectDirs(files: readonly string[]): string[] {
  const dirs = new Set<string>();
  for (const file of files) {
    let cur = parentDirOf(file);
    while (cur) {
      dirs.add(cur);
      cur = parentDirOf(cur);
    }
  }
  return [...dirs].sort();
}

function addHierarchy(ctx: BuildCtx): void {
  const repoEv = evFor(ctx, ".", 1, 1, sha256Hex(`${ctx.meta.name}:${ctx.meta.commitSha}`));
  addNode(
    ctx,
    "repository",
    ctx.repoId,
    {
      name: ctx.meta.name,
      url: ctx.meta.url,
      default_branch: ctx.meta.defaultBranch,
      tree_snapshot: ctx.meta.commitSha,
    },
    repoEv,
  );
  for (const dir of collectDirs(ctx.meta.files)) {
    const dirId = entityId("directory", [dir, ctx.repoId]);
    const dirEv = evFor(ctx, dir, 1, 1, sha256Hex(`${dir}:${ctx.meta.commitSha}`));
    addNode(ctx, "directory", dirId, { path: dir }, dirEv);
    const parent = parentDirOf(dir);
    addEdge(ctx, "contains", parent ? entityId("directory", [parent, ctx.repoId]) : ctx.repoId, dirId, dirEv);
    addEdge(ctx, "code.directory-repository", dirId, ctx.repoId, dirEv);
  }
}

function moduleNameFor(relDir: string, buf: Buffer): string {
  try {
    const parsed = JSON.parse(buf.toString("utf8")) as { name?: unknown };
    return typeof parsed.name === "string" && parsed.name.trim() ? parsed.name.trim() : relDir;
  } catch {
    return relDir;
  }
}

function maybeAddModule(ctx: BuildCtx, rel: string, parent: string, buf: Buffer, ev: FillEvidence): void {
  if (rel !== "package.json" && !rel.endsWith("/package.json")) return;
  const modName = moduleNameFor(parent || ctx.meta.name, buf);
  const modId = entityId("module", [modName, null]);
  const targetId = parent ? entityId("directory", [parent, ctx.repoId]) : ctx.repoId;
  addNode(ctx, "module", modId, { name: modName }, ev);
  addEdge(ctx, "contains", modId, targetId, ev);
  if (parent) addEdge(ctx, "code.module-folder", modId, targetId, ev);
}

function decodeFile(buf: Buffer): { isBinary: boolean; text: string; lines: number | null } {
  const isBinary = buf.subarray(0, 4096).includes(0);
  const text = isBinary ? "" : buf.toString("utf8");
  return { isBinary, text, lines: isBinary ? null : text.split("\n").length };
}

function addOneFile(ctx: BuildCtx, rel: string, buf: Buffer): void {
  const info = decodeFile(buf);
  const digest = sha256Hex(buf);
  const ev = evFor(ctx, rel, 1, info.lines ?? 1, digest);
  const fileId = ctx.fileIds.get(rel) ?? entityId("file", [rel, ctx.repoId]);
  const vals = {
    path: rel,
    bytes: buf.byteLength,
    form: info.isBinary ? "binary" : "text",
    lines: info.lines,
    language: languageOf(rel),
  };
  addNode(ctx, "file", fileId, vals, ev);
  const parent = parentDirOf(rel);
  const ownerId = parent ? entityId("directory", [parent, ctx.repoId]) : ctx.repoId;
  addEdge(ctx, "contains", ownerId, fileId, ev);
  addEdge(ctx, "code.file-repository", fileId, ctx.repoId, ev);
  maybeAddModule(ctx, rel, parent, buf, ev);
  if (!info.isBinary && isCodeFile(rel)) addCodeContents(ctx, rel, fileId, info.text, digest);
}

export function buildRepoBatch(
  meta: RepoMeta,
  validFrom: string,
  verifiedAt: string,
  revision: string | undefined,
  signal: AbortSignal,
): FillFactBatch {
  const repoId = entityId("repository", [meta.name, null]);
  const fileIds = new Map(meta.files.map((rel) => [rel, entityId("file", [rel, repoId])]));
  const ctx: BuildCtx = {
    meta,
    repoId,
    fileSet: new Set(meta.files),
    fileIds,
    validFrom,
    verifiedAt,
    ...(revision !== undefined ? { revision } : {}),
    facts: [],
    seenEdges: new Set(),
  };
  addHierarchy(ctx);
  for (const rel of meta.files) {
    signal.throwIfAborted();
    const buf = readRepoFile(meta, rel, revision);
    if (buf) addOneFile(ctx, rel, buf);
  }
  addAuthors(ctx);
  return { producerId: PRODUCER_ID, commitSha: meta.commitSha, facts: ctx.facts };
}
