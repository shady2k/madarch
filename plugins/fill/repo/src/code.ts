import type { FillEdgeFact, FillEvidence, FillFact, FillNodeFact } from "@madarch/contract-fill";
import { edgeId, entityId, makeEvidence, sha256Hex, type AuthorCommit, type RepoMeta } from "./git.ts";
import { languageOf, resolveRelativeImport } from "./resolve.ts";
import { extractImports, extractSymbols } from "./symbols.ts";

const TEST_FILE_RE = /(^|\/)(__tests__|tests?)\/|\.(test|spec)\.[cm]?[jt]sx?$/;

export interface BuildCtx {
  readonly meta: RepoMeta;
  readonly repoId: string;
  readonly fileSet: ReadonlySet<string>;
  readonly fileIds: ReadonlyMap<string, string>;
  readonly validFrom: string;
  readonly verifiedAt: string;
  readonly revision?: string;
  readonly facts: FillFact[];
  readonly seenEdges: Set<string>;
}

export function addNode(
  ctx: BuildCtx,
  type: string,
  id: string,
  value: Record<string, unknown>,
  ev: FillEvidence,
): void {
  const title =
    typeof value.title === "string"
      ? value.title
      : typeof value.name === "string"
        ? value.name
        : typeof value.path === "string"
          ? value.path
          : id;
  const fact: FillNodeFact = {
    kind: "node",
    entityType: type,
    id,
    value: { ...value, title, version: 1 },
    evidence: ev,
    validFrom: ctx.validFrom,
  };
  ctx.facts.push(fact);
}

export function addEdge(
  ctx: BuildCtx,
  relationType: string,
  fromId: string,
  toId: string,
  ev: FillEvidence,
  extra: Record<string, unknown> = {},
): void {
  if (fromId === toId) return;
  const id = edgeId(relationType, fromId, toId);
  if (ctx.seenEdges.has(id)) return;
  ctx.seenEdges.add(id);
  const fact: FillEdgeFact = {
    kind: "edge",
    relationType,
    id,
    fromId,
    toId,
    value: { ...extra, version: 1 },
    evidence: ev,
    validFrom: ctx.validFrom,
  };
  ctx.facts.push(fact);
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

export function addCodeContents(ctx: BuildCtx, rel: string, fileId: string, text: string, digest: string): void {
  const seenSyms = new Set<string>();
  const language = languageOf(rel);
  const isTest = TEST_FILE_RE.test(rel);
  for (const sym of extractSymbols(text)) {
    if (seenSyms.has(sym.name)) continue;
    seenSyms.add(sym.name);
    const symId = entityId("symbol", [sym.name, fileId]);
    const ev = evFor(ctx, rel, sym.lineStart, sym.lineEnd, digest);
    const vals = {
      name: sym.name,
      symbol_kind: sym.kind,
      qualified_name: `${rel}#${sym.name}`,
      language,
      exported: sym.exported,
      abstract: sym.isAbstract,
      test: isTest,
      line_start: sym.lineStart,
      line_end: sym.lineEnd,
    };
    addNode(ctx, "symbol", symId, vals, ev);
    addEdge(ctx, "contains", fileId, symId, ev);
    addEdge(ctx, "code.symbol-file", symId, fileId, ev);
  }
  for (const imp of extractImports(text)) {
    const target = resolveRelativeImport(rel, imp.specifier, ctx.fileSet);
    const targetId = target ? ctx.fileIds.get(target) : undefined;
    if (!targetId) continue;
    addEdge(ctx, "imports", fileId, targetId, evFor(ctx, rel, imp.line, imp.line, digest), {
      specifier: imp.specifier,
    });
  }
}

function personUid(commit: AuthorCommit): string {
  return (commit.email || commit.name).trim().toLowerCase();
}

export function addAuthors(ctx: BuildCtx): void {
  const seenPeople = new Set<string>();
  for (const commit of ctx.meta.commits) {
    const uid = personUid(commit);
    if (!uid) continue;
    const id = entityId("person", [uid, null]);
    const repoEv = makeEvidence(ctx.meta.name, ".", 1, 1, commit.sha, sha256Hex(commit.sha), ctx.verifiedAt);
    if (!seenPeople.has(uid)) {
      seenPeople.add(uid);
      addNode(ctx, "person", id, { uid, name: commit.name, email: commit.email || null }, repoEv);
    }
    addEdge(ctx, "authoredBy", ctx.repoId, id, repoEv);
    for (const file of commit.files) {
      const fileId = ctx.fileIds.get(file);
      if (!fileId) continue;
      addEdge(
        ctx,
        "authoredBy",
        fileId,
        id,
        makeEvidence(ctx.meta.name, file, 1, 1, commit.sha, sha256Hex(`${commit.sha}:${file}`), ctx.verifiedAt),
      );
    }
  }
}
