import type { FillEntityIntent, FillEvidence, FillIntent, FillRelationIntent } from "@madarch/contract-fill";
import { makeEvidence, sha256Hex, type AuthorCommit, type RepoMeta } from "./git.ts";
import { languageOf, resolveRelativeImport } from "./resolve.ts";
import { extractImports, extractSymbols } from "./symbols.ts";

const TEST_FILE_RE = /(^|\/)(__tests__|tests?)\/|\.(test|spec)\.[cm]?[jt]sx?$/;
export interface RepoKinds {
  readonly repository: string;
  readonly directory: string;
  readonly file: string;
  readonly module: string;
  readonly symbol: string;
  readonly person: string;
}

export interface RepoRelations {
  readonly moduleFolder: string;
}

export interface BuildCtx {
  readonly kinds: RepoKinds;
  readonly relations: RepoRelations;
  readonly meta: RepoMeta;
  readonly repoRef: string;
  readonly fileSet: ReadonlySet<string>;
  readonly fileRefs: ReadonlyMap<string, string>;
  readonly validFrom: string;
  readonly verifiedAt: string;
  readonly revision?: string;
  readonly intents: FillIntent[];
  readonly seenRelations: Set<string>;
}

export const refFor = (kind: string, ...parts: readonly string[]): string => `${kind}:${parts.join(":")}`;

export function addEntity(
  ctx: BuildCtx,
  entityKind: string,
  ref: string,
  fields: Record<string, unknown>,
  ev: FillEvidence,
  owner?: { readonly ref: string; readonly kind: string },
): void {
  const intent: FillEntityIntent = {
    intent: "entity",
    ref,
    entityKind,
    fields,
    ...(owner ? { ownerRef: owner.ref, ownerKind: owner.kind } : {}),
    evidence: ev,
    validFrom: ctx.validFrom,
  };
  ctx.intents.push(intent);
}

export function addRelation(
  ctx: BuildCtx,
  relationType: string,
  fromRef: string,
  fromKind: string,
  toRef: string,
  toKind: string,
  ev: FillEvidence,
  note?: string,
): void {
  if (fromRef === toRef) return;
  const key = `${relationType}|${fromRef}|${toRef}`;
  if (ctx.seenRelations.has(key)) return;
  ctx.seenRelations.add(key);
  const intent: FillRelationIntent = {
    intent: "relation",
    relationType,
    fromRef,
    fromKind,
    toRef,
    toKind,
    ...(note !== undefined ? { note } : {}),
    evidence: ev,
    validFrom: ctx.validFrom,
  };
  ctx.intents.push(intent);
}

export function evFor(
  ctx: BuildCtx,
  relPath: string,
  lineStart: number,
  lineEnd: number,
  digest: string,
): FillEvidence {
  return makeEvidence(ctx.meta.name, relPath, lineStart, lineEnd, ctx.meta.commitSha, digest, ctx.verifiedAt);
}

function sourceExcerpt(lines: readonly string[], start: number, end: number): string | null {
  const excerpt = lines.slice(start - 1, Math.min(end, start + 99)).join("\n");
  return excerpt.length <= 8000 ? excerpt : null;
}

function addSymbols(ctx: BuildCtx, rel: string, fileRef: string, text: string, digest: string): void {
  const lines = text.split("\n");
  const seenSyms = new Set<string>();
  const language = languageOf(rel);
  const isTest = TEST_FILE_RE.test(rel);
  for (const sym of extractSymbols(text)) {
    if (seenSyms.has(sym.name)) continue;
    seenSyms.add(sym.name);
    const symRef = refFor(ctx.kinds.symbol, ctx.meta.name, `${rel}#${sym.name}`);
    const ev = evFor(ctx, rel, sym.lineStart, sym.lineEnd, digest);
    const vals = {
      name: sym.name,
      path: rel,
      sourceLineStart: sym.lineStart,
      code: sourceExcerpt(lines, sym.lineStart, sym.lineEnd),
      symbol_kind: sym.kind,
      qualified_name: `${rel}#${sym.name}`,
      language,
      exported: sym.exported,
      abstract: sym.isAbstract,
      test: isTest,
      line_start: sym.lineStart,
      line_end: sym.lineEnd,
    };
    addEntity(ctx, ctx.kinds.symbol, symRef, vals, ev, { ref: fileRef, kind: ctx.kinds.file });
    addRelation(ctx, "contains", fileRef, ctx.kinds.file, symRef, ctx.kinds.symbol, ev);
  }
}

export function addCodeContents(ctx: BuildCtx, rel: string, fileRef: string, text: string, digest: string): void {
  addSymbols(ctx, rel, fileRef, text, digest);
  for (const imp of extractImports(text)) {
    const target = resolveRelativeImport(rel, imp.specifier, ctx.fileSet);
    const targetRef = target ? ctx.fileRefs.get(target) : undefined;
    if (!targetRef) continue;
    addRelation(
      ctx,
      "imports",
      fileRef,
      ctx.kinds.file,
      targetRef,
      ctx.kinds.file,
      evFor(ctx, rel, imp.line, imp.line, digest),
      imp.specifier,
    );
  }
}

const personUid = (commit: AuthorCommit): string => (commit.email || commit.name).trim().toLowerCase();

export function addAuthors(ctx: BuildCtx): void {
  const seenPeople = new Set<string>();
  for (const commit of ctx.meta.commits) {
    const uid = personUid(commit);
    if (!uid) continue;
    const personRef = refFor(ctx.kinds.person, uid);
    const repoEv = makeEvidence(ctx.meta.name, ".", 1, 1, commit.sha, sha256Hex(commit.sha), ctx.verifiedAt);
    if (!seenPeople.has(uid)) {
      seenPeople.add(uid);
      addEntity(ctx, ctx.kinds.person, personRef, { uid, name: commit.name, email: commit.email || null }, repoEv);
    }
    addRelation(ctx, "authoredBy", ctx.repoRef, ctx.kinds.repository, personRef, ctx.kinds.person, repoEv);
    for (const file of commit.files) {
      const fileRef = ctx.fileRefs.get(file);
      if (!fileRef) continue;
      const ev = makeEvidence(
        ctx.meta.name,
        file,
        1,
        1,
        commit.sha,
        sha256Hex(`${commit.sha}:${file}`),
        ctx.verifiedAt,
      );
      addRelation(ctx, "authoredBy", fileRef, ctx.kinds.file, personRef, ctx.kinds.person, ev);
    }
  }
}
