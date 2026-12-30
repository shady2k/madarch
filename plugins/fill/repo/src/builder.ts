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
import type { SourceFile } from "@madarch/contract-source";
import { sha256Hex, type RepoMeta } from "./git.ts";
import { createImportResolver, languageOf } from "./resolve.ts";
import { isCodeFile } from "./symbols.ts";

const PRODUCER_ID = "repo";

function parentDirOf(rel: string): string {
  const slash = rel.lastIndexOf("/");
  return slash >= 0 ? rel.slice(0, slash) : "";
}

function collectDirs(files: Iterable<string>): string[] {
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
  for (const dir of collectDirs(ctx.fileSet)) {
    const dirRef = refFor(ctx.kinds.directory, ctx.meta.name, dir);
    const dirEv = evFor(ctx, dir, 1, 1, sha256Hex(`${dir}:${ctx.meta.commitSha}`));
    addEntity(ctx, ctx.kinds.directory, dirRef, { path: dir }, dirEv, { ref: ctx.repoRef, kind: ctx.kinds.repository });
    const parent = parentDirOf(dir);
    const parentRef = parent ? refFor(ctx.kinds.directory, ctx.meta.name, parent) : ctx.repoRef;
    const parentKind = parent ? ctx.kinds.directory : ctx.kinds.repository;
    addRelation(
      ctx,
      ctx.relations.codeContains ?? ctx.relations.contains,
      parentRef,
      parentKind,
      dirRef,
      ctx.kinds.directory,
      dirEv,
    );
  }
}

function moduleNameFor(relDir: string, content: string): string {
  try {
    const parsed = JSON.parse(content) as { name?: unknown };
    return typeof parsed.name === "string" && parsed.name.trim() ? parsed.name.trim() : relDir;
  } catch {
    return relDir;
  }
}

function maybeAddModule(ctx: BuildCtx, rel: string, parent: string, content: string, ev: FillEvidence): void {
  if (rel !== "package.json" && !rel.endsWith("/package.json")) return;
  const modName = moduleNameFor(parent || ctx.meta.name, content);
  const modRef = refFor(ctx.kinds.module, modName);
  const targetRef = parent ? refFor(ctx.kinds.directory, ctx.meta.name, parent) : ctx.repoRef;
  const targetKind = parent ? ctx.kinds.directory : ctx.kinds.repository;
  addEntity(ctx, ctx.kinds.module, modRef, { name: modName }, ev, { ref: ctx.repoRef, kind: ctx.kinds.repository });
  addRelation(ctx, ctx.relations.contains, modRef, ctx.kinds.module, targetRef, targetKind, ev);
  if (parent)
    addRelation(ctx, ctx.relations.moduleFolder, modRef, ctx.kinds.module, targetRef, ctx.kinds.directory, ev);
}

function fileFields(file: SourceFile, lines: number | null) {
  return {
    path: file.path,
    bytes: file.bytes,
    form: file.binary ? "binary" : "text",
    lines,
    language: languageOf(file.path),
  };
}
function addOneFile(ctx: BuildCtx, file: SourceFile): void {
  const { path: rel, content, binary, digest } = file;
  const lines = binary ? null : content.split("\n").length;
  const ev = evFor(ctx, rel, 1, lines ?? 1, digest);
  const fileRef = ctx.fileRefs.get(rel) ?? refFor(ctx.kinds.file, ctx.meta.name, rel);
  addEntity(ctx, ctx.kinds.file, fileRef, fileFields(file, lines), ev, {
    ref: ctx.repoRef,
    kind: ctx.kinds.repository,
  });
  const parent = parentDirOf(rel);
  const ownerRef = parent ? refFor(ctx.kinds.directory, ctx.meta.name, parent) : ctx.repoRef;
  addRelation(
    ctx,
    ctx.relations.codeContains ?? ctx.relations.contains,
    ownerRef,
    parent ? ctx.kinds.directory : ctx.kinds.repository,
    fileRef,
    ctx.kinds.file,
    ev,
  );
  maybeAddModule(ctx, rel, parent, content, ev);
  if (!binary && isCodeFile(rel)) addCodeContents(ctx, rel, fileRef, content, digest);
}

export function buildRepoBatch(
  meta: RepoMeta,
  kinds: RepoKinds,
  relations: RepoRelations,
  validFrom: string,
  verifiedAt: string,
  signal: AbortSignal,
): FillBatch {
  const repoRef = refFor(kinds.repository, meta.name);
  const fileRefs = new Map(meta.files.map(({ path }) => [path, refFor(kinds.file, meta.name, path)]));
  const [fileSet, seenRelations, intents] = [new Set(fileRefs.keys()), new Set<string>(), [] as BuildCtx["intents"]];
  const resolveImport = createImportResolver(meta.files, fileSet);
  const ctx: BuildCtx = {
    kinds,
    relations,
    meta,
    repoRef,
    fileSet,
    resolveImport,
    fileRefs,
    validFrom,
    verifiedAt,
    intents,
    seenRelations,
  };
  addHierarchy(ctx);
  for (const file of meta.files) {
    signal.throwIfAborted();
    addOneFile(ctx, file);
  }
  addAuthors(ctx);
  return { producerId: PRODUCER_ID, commitSha: meta.commitSha, intents: ctx.intents };
}
