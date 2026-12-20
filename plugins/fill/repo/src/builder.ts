import type { FillBatch, FillEvidence } from "@madarch/contract-fill";
import {
  addAuthors,
  addCodeContents,
  addEntity,
  addRelation,
  evFor,
  refFor,
  type BuildCtx,
  type RepoKinds,
  type RepoRelations,
} from "./code.ts";
import { readRepoFile, sha256Hex, type RepoMeta } from "./git.ts";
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
  addEntity(
    ctx,
    ctx.kinds.repository,
    ctx.repoRef,
    {
      name: ctx.meta.name,
      url: ctx.meta.url,
      default_branch: ctx.meta.defaultBranch,
      tree_snapshot: ctx.meta.commitSha,
    },
    repoEv,
  );
  for (const dir of collectDirs(ctx.meta.files)) {
    const dirRef = refFor(ctx.kinds.directory, ctx.meta.name, dir);
    const dirEv = evFor(ctx, dir, 1, 1, sha256Hex(`${dir}:${ctx.meta.commitSha}`));
    addEntity(ctx, ctx.kinds.directory, dirRef, { path: dir }, dirEv, { ref: ctx.repoRef, kind: ctx.kinds.repository });
    const parent = parentDirOf(dir);
    const parentRef = parent ? refFor(ctx.kinds.directory, ctx.meta.name, parent) : ctx.repoRef;
    const parentKind = parent ? ctx.kinds.directory : ctx.kinds.repository;
    addRelation(ctx, "contains", parentRef, parentKind, dirRef, ctx.kinds.directory, dirEv);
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
  const modRef = refFor(ctx.kinds.module, modName);
  const targetRef = parent ? refFor(ctx.kinds.directory, ctx.meta.name, parent) : ctx.repoRef;
  const targetKind = parent ? ctx.kinds.directory : ctx.kinds.repository;
  addEntity(ctx, ctx.kinds.module, modRef, { name: modName }, ev);
  addRelation(ctx, "contains", modRef, ctx.kinds.module, targetRef, targetKind, ev);
  if (parent)
    addRelation(ctx, ctx.relations.moduleFolder, modRef, ctx.kinds.module, targetRef, ctx.kinds.directory, ev);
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
  const fileRef = ctx.fileRefs.get(rel) ?? refFor(ctx.kinds.file, ctx.meta.name, rel);
  const vals = {
    path: rel,
    bytes: buf.byteLength,
    form: info.isBinary ? "binary" : "text",
    lines: info.lines,
    language: languageOf(rel),
  };
  addEntity(ctx, ctx.kinds.file, fileRef, vals, ev, { ref: ctx.repoRef, kind: ctx.kinds.repository });
  const parent = parentDirOf(rel);
  const ownerRef = parent ? refFor(ctx.kinds.directory, ctx.meta.name, parent) : ctx.repoRef;
  addRelation(
    ctx,
    "contains",
    ownerRef,
    parent ? ctx.kinds.directory : ctx.kinds.repository,
    fileRef,
    ctx.kinds.file,
    ev,
  );
  maybeAddModule(ctx, rel, parent, buf, ev);
  if (!info.isBinary && isCodeFile(rel)) addCodeContents(ctx, rel, fileRef, info.text, digest);
}

export function buildRepoBatch(
  meta: RepoMeta,
  kinds: RepoKinds,
  relations: RepoRelations,
  validFrom: string,
  verifiedAt: string,
  revision: string | undefined,
  signal: AbortSignal,
): FillBatch {
  const repoRef = refFor(kinds.repository, meta.name);
  const fileRefs = new Map(meta.files.map((rel) => [rel, refFor(kinds.file, meta.name, rel)]));
  const [fileSet, seenRelations, intents] = [new Set(meta.files), new Set<string>(), [] as BuildCtx["intents"]];
  const base = { kinds, relations, meta, repoRef, fileSet, fileRefs, validFrom, verifiedAt, intents, seenRelations };
  const ctx: BuildCtx = revision !== undefined ? { ...base, revision } : base;
  addHierarchy(ctx);
  for (const rel of meta.files) {
    signal.throwIfAborted();
    const buf = readRepoFile(meta, rel, revision);
    if (buf) addOneFile(ctx, rel, buf);
  }
  addAuthors(ctx);
  return { producerId: PRODUCER_ID, commitSha: meta.commitSha, intents: ctx.intents };
}
