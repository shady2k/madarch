import type { FillBatch, FillEntityIntent, FillEvidence, FillIntent, FillRelationIntent } from "@madarch/contract-fill";
import { makeEvidence, type MarkdownFile, type MarkdownRepo } from "./files.ts";
import { parseMarkdown, type ParsedMarkdown, type ParsedSection } from "./parse.ts";

const PRODUCER_ID = "markdown";
export interface MarkdownKinds {
  readonly document: string;
  readonly adr: string;
  readonly term: string;
}
const DOC_KINDS = new Set(["overview", "guide", "runbook", "note"]);
const ADR_STATUSES = new Set(["proposed", "accepted", "superseded", "deprecated", "rejected"]);
const MAX_CONTENT_LEN = 16000;
interface BuildCtx {
  readonly kinds: MarkdownKinds;
  readonly repo: MarkdownRepo;
  readonly validFrom: string;
  readonly verifiedAt: string;
  readonly intents: FillIntent[];
  readonly seenRelations: Set<string>;
}

const refFor = (kind: string, id: string): string => `${kind}:${id}`;
const slug = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9а-яё]+/gi, "-")
    .replace(/^-+|-+$/g, "") || "item";

function docKindOf(relPath: string, frontmatter: Readonly<Record<string, string>>): string {
  const explicit = frontmatter.kind?.toLowerCase();
  if (explicit && DOC_KINDS.has(explicit)) return explicit;
  const lower = relPath.toLowerCase();
  if (/(readme|overview|index)\.(md|mdx)$/.test(lower)) return "overview";
  if (/(runbook|ops|incident)/.test(lower)) return "runbook";
  return /(guide|docs\/|contributing)/.test(lower) ? "guide" : "note";
}

function adrStatusOf(raw?: string): string {
  const lower = raw?.trim().toLowerCase() ?? "";
  return ADR_STATUSES.has(lower) ? lower : "proposed";
}

const sectionBody = (sections: readonly ParsedSection[], pattern: RegExp): string | undefined =>
  sections.find((s) => pattern.test(s.heading))?.body.trim() || undefined;

function addEntity(
  ctx: BuildCtx,
  entityKind: string,
  ref: string,
  fields: Record<string, unknown>,
  ev: FillEvidence,
): void {
  const intent: FillEntityIntent = {
    intent: "entity",
    ref,
    entityKind,
    fields,
    evidence: ev,
    validFrom: ctx.validFrom,
  };
  ctx.intents.push(intent);
}

function addRelation(
  ctx: BuildCtx,
  relationType: string,
  fromRef: string,
  fromKind: string,
  toRef: string,
  toKind: string,
  ev: FillEvidence,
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
    evidence: ev,
    validFrom: ctx.validFrom,
  };
  ctx.intents.push(intent);
}

function evFor(ctx: BuildCtx, file: MarkdownFile, lineStart = 1, lineEnd = file.lines): FillEvidence {
  return makeEvidence(
    ctx.repo.sourceName,
    file.path,
    lineStart,
    lineEnd,
    ctx.repo.commitSha,
    file.digest,
    ctx.verifiedAt,
  );
}

function sourceLineStartOf(file: MarkdownFile, parsed: ParsedMarkdown): number {
  const body = file.content
    .split("\n")
    .slice(parsed.bodyStartLine - 1)
    .join("\n");
  const leading = body.slice(0, body.length - body.trimStart().length);
  return parsed.bodyStartLine + leading.split("\n").length - 1;
}

function addDocument(ctx: BuildCtx, file: MarkdownFile, parsed: ParsedMarkdown): string {
  const identifier = parsed.frontmatter.identifier ?? file.path.replace(/\.(md|mdx)$/i, "");
  const docRef = refFor(ctx.kinds.document, identifier);
  const content = parsed.body.length > MAX_CONTENT_LEN ? parsed.body.slice(0, MAX_CONTENT_LEN) : parsed.body;
  const vals = {
    identifier,
    sourceLineStart: sourceLineStartOf(file, parsed),
    kind: docKindOf(file.path, parsed.frontmatter),
    title: parsed.title,
    content,
    path: file.path,
    sourceRef: `${ctx.repo.commitSha}:${file.path}:1-${String(file.lines)}`,
    verifiedAt: ctx.verifiedAt,
  };
  addEntity(ctx, ctx.kinds.document, docRef, vals, evFor(ctx, file));
  return docRef;
}

function addAdr(ctx: BuildCtx, file: MarkdownFile, parsed: ParsedMarkdown, docRef: string): void {
  const identifier = parsed.frontmatter.identifier ?? file.path.replace(/\.(md|mdx)$/i, "");
  const adrRef = refFor(ctx.kinds.adr, identifier);
  const ev = evFor(ctx, file);
  const fallback = parsed.body.split(/\n\s*\n/)[0]?.trim() || parsed.title;
  const vals = {
    identifier,
    title: parsed.title,
    status: adrStatusOf(parsed.frontmatter.status),
    context: sectionBody(parsed.sections, /^(context|контекст|problem|проблема)/i) ?? fallback,
    decision: sectionBody(parsed.sections, /^(decision|решение)/i) ?? fallback,
    consequences: sectionBody(parsed.sections, /^(consequences|последствия|trade-?offs)/i) ?? "",
    date: parsed.frontmatter.date ?? ctx.verifiedAt.slice(0, 10),
    tags: ["adr"],
  };
  addEntity(ctx, ctx.kinds.adr, adrRef, vals, ev);
  addRelation(ctx, "documents", docRef, ctx.kinds.document, adrRef, ctx.kinds.adr, ev);
}

function addGlossary(ctx: BuildCtx, file: MarkdownFile, parsed: ParsedMarkdown, docRef: string): void {
  for (const term of parsed.glossaryTerms) {
    const identifier = slug(term.name);
    const termRef = refFor(ctx.kinds.term, identifier);
    const ev = evFor(ctx, file, term.lineStart, term.lineEnd);
    const vals = {
      identifier,
      name: term.name,
      definition: term.definition,
      status: "active",
      context: file.path,
    };
    addEntity(ctx, ctx.kinds.term, termRef, vals, ev);
    addRelation(ctx, "defines", docRef, ctx.kinds.document, termRef, ctx.kinds.term, ev);
  }
}

export function buildMarkdownBatch(
  repo: MarkdownRepo,
  kinds: MarkdownKinds,
  validFrom: string,
  verifiedAt: string,
): FillBatch {
  const ctx: BuildCtx = { kinds, repo, validFrom, verifiedAt, intents: [], seenRelations: new Set() };
  for (const file of repo.files) {
    const parsed = parseMarkdown(file.path, file.content);
    const docRef = addDocument(ctx, file, parsed);
    if (parsed.isAdr) addAdr(ctx, file, parsed, docRef);
    addGlossary(ctx, file, parsed, docRef);
  }
  return { producerId: PRODUCER_ID, commitSha: repo.commitSha, intents: ctx.intents };
}
