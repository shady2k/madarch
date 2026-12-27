import type { FillEntityIntent, FillEvidence, FillIntent, FillRelationIntent } from "@madarch/contract-fill";
import type { SourceCommit } from "@madarch/contract-source";
import { makeEvidence, sha256Hex, type RepoMeta } from "./git.ts";
import { languageOf } from "./resolve.ts";
import { extractImports, extractSymbols } from "./symbols.ts";
const TEST_FILE_RE = /(^|\/)(__tests__|tests?)\/|\.(test|spec)\.[cm]?[jt]sx?$/;
export interface RepoKinds {
  readonly repository: string;
  readonly directory: string;
  readonly file: string;
  readonly module: string;
  readonly symbol: string;
  readonly account: string;
  readonly commit: string;
}
export interface RepoRelations {
  readonly moduleFolder: string;
  readonly contains: string;
  readonly imports: string;
  readonly authoredBy: string;
  readonly commit: string;
}

export interface BuildCtx {
  readonly kinds: RepoKinds;
  readonly relations: RepoRelations;
  readonly meta: RepoMeta;
  readonly repoRef: string;
  readonly fileSet: ReadonlySet<string>;
  readonly resolveImport: (fromFile: string, specifier: string) => string | undefined;
  readonly fileRefs: ReadonlyMap<string, string>;
  readonly validFrom: string;
  readonly verifiedAt: string;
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

export function addCodeContents(ctx: BuildCtx, rel: string, fileRef: string, text: string, digest: string): void {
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
      code: lines
        .slice(sym.lineStart - 1, Math.min(sym.lineEnd, sym.lineStart + 99))
        .join("\n")
        .slice(0, 8000),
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
    addRelation(ctx, ctx.relations.contains, fileRef, ctx.kinds.file, symRef, ctx.kinds.symbol, ev);
  }
  for (const imp of extractImports(text)) {
    const target = ctx.resolveImport(rel, imp.specifier);
    const targetRef = target ? ctx.fileRefs.get(target) : undefined;
    if (!targetRef) continue;
    const fileKind = ctx.kinds.file;
    const evidence = evFor(ctx, rel, imp.line, imp.line, digest);
    addRelation(ctx, ctx.relations.imports, fileRef, fileKind, targetRef, fileKind, evidence, imp.specifier);
  }
}

const BOT_RE = /\[bot\]$|\b(?:dependabot|renovate|github-actions|gitlab-ci)\b|(?:^|[-_.\s])bot(?:$|[-_.\s@])/i;

function classifyAccountKind(name: string, email: string): "user" | "bot" {
  return BOT_RE.test(name) || BOT_RE.test(email) ? "bot" : "user";
}

function accountUid(commit: SourceCommit): string {
  const name = commit.name.trim().toLowerCase();
  const email = commit.email.trim().toLowerCase();
  if (name && email) return `${name}<${email}>`;
  return name || email;
}

export function addAuthors(ctx: BuildCtx): void {
  const seenAccounts = new Set<string>();
  const seenCommits = new Set<string>();
  const seenHistoricalFiles = new Set<string>();
  const deletedAt = new Map<string, string>();
  for (const commit of ctx.meta.commits) {
    if (!commit.deletedFiles?.length || !commit.authorDate) continue;
    for (const file of commit.deletedFiles) {
      if (!deletedAt.has(file)) deletedAt.set(file, commit.authorDate);
    }
  }
  for (const commit of ctx.meta.commits) {
    const uid = accountUid(commit);
    if (!uid) continue;
    const accountRef = refFor(ctx.kinds.account, uid);
    const commitRef = refFor(ctx.kinds.commit, commit.sha);
    const repoEv = makeEvidence(ctx.meta.name, ".", 1, 1, commit.sha, sha256Hex(commit.sha), ctx.verifiedAt);
    if (!seenAccounts.has(uid)) {
      seenAccounts.add(uid);
      const kind = classifyAccountKind(commit.name, commit.email);
      addEntity(
        ctx,
        ctx.kinds.account,
        accountRef,
        { uid, name: commit.name, kind, email: commit.email || null, handle: commit.name || null, source: "git" },
        repoEv,
      );
    }
    if (!seenCommits.has(commit.sha)) {
      seenCommits.add(commit.sha);
      addEntity(
        ctx,
        ctx.kinds.commit,
        commitRef,
        {
          hash: commit.sha,
          commitSubject: commit.subject || null,
          author_date: commit.authorDate || null,
        },
        repoEv,
        { ref: ctx.repoRef, kind: ctx.kinds.repository },
      );
    }
    addRelation(ctx, ctx.relations.authoredBy, commitRef, ctx.kinds.commit, accountRef, ctx.kinds.account, repoEv);
    addRelation(ctx, ctx.relations.commit, commitRef, ctx.kinds.commit, ctx.repoRef, ctx.kinds.repository, repoEv);
    for (const file of commit.files) {
      let fileRef = ctx.fileRefs.get(file);
      const ev = makeEvidence(
        ctx.meta.name,
        file,
        1,
        1,
        commit.sha,
        sha256Hex(`${commit.sha}:${file}`),
        ctx.verifiedAt,
      );
      if (!fileRef) {
        fileRef = refFor(ctx.kinds.file, ctx.meta.name, file);
        if (!seenHistoricalFiles.has(file)) {
          seenHistoricalFiles.add(file);
          const removedAt = deletedAt.get(file);
          addEntity(
            ctx,
            ctx.kinds.file,
            fileRef,
            {
              path: file,
              language: languageOf(file),
              ...(removedAt ? { removed_at: removedAt } : {}),
            },
            ev,
            { ref: ctx.repoRef, kind: ctx.kinds.repository },
          );
        }
      }
      addRelation(ctx, ctx.relations.commit, commitRef, ctx.kinds.commit, fileRef, ctx.kinds.file, ev);
    }
  }
}
