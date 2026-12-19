import type { FillEdgeFact, FillEvidence, FillFact, FillFactBatch, FillNodeFact } from "@madarch/contract-fill";
import { edgeId, entityId, makeEvidence, type MarkdownFile, type MarkdownRepo } from "./files.ts";
import { parseMarkdown, type ParsedMarkdown, type ParsedSection } from "./parse.ts";

const PRODUCER_ID = "markdown";
const DOC_KINDS = new Set(["overview", "guide", "runbook", "note"]);
const ADR_STATUSES = new Set(["proposed", "accepted", "superseded", "deprecated", "rejected"]);
const MAX_CONTENT_LEN = 16000;

interface BuildCtx {
  readonly repo: MarkdownRepo;
  readonly validFrom: string;
  readonly verifiedAt: string;
  readonly facts: FillFact[];
  readonly seenEdges: Set<string>;
}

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

function addNode(ctx: BuildCtx, type: string, id: string, value: Record<string, unknown>, ev: FillEvidence): void {
  const fact: FillNodeFact = {
    kind: "node",
    entityType: type,
    id,
    value: { ...value, version: 1 },
    evidence: ev,
    validFrom: ctx.validFrom,
  };
  ctx.facts.push(fact);
}

function addEdge(ctx: BuildCtx, relType: string, fromId: string, toId: string, ev: FillEvidence): void {
  if (fromId === toId) return;
  const id = edgeId(relType, fromId, toId);
  if (ctx.seenEdges.has(id)) return;
  ctx.seenEdges.add(id);
  const fact: FillEdgeFact = {
    kind: "edge",
    relationType: relType,
    id,
    fromId,
    toId,
    value: { version: 1 },
    evidence: ev,
    validFrom: ctx.validFrom,
  };
  ctx.facts.push(fact);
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

function addDocument(ctx: BuildCtx, file: MarkdownFile, parsed: ParsedMarkdown): string {
  const identifier = parsed.frontmatter.identifier ?? file.path.replace(/\.(md|mdx)$/i, "");
  const docId = entityId("document", [identifier, null]);
  const content = parsed.body.length > MAX_CONTENT_LEN ? parsed.body.slice(0, MAX_CONTENT_LEN) : parsed.body;
  const vals = {
    identifier,
    kind: docKindOf(file.path, parsed.frontmatter),
    title: parsed.title,
    content,
    path: file.path,
    sourceRef: `${ctx.repo.commitSha}:${file.path}:1-${String(file.lines)}`,
    verifiedAt: ctx.verifiedAt,
  };
  addNode(ctx, "document", docId, vals, evFor(ctx, file));
  return docId;
}

function addAdr(ctx: BuildCtx, file: MarkdownFile, parsed: ParsedMarkdown, docId: string): void {
  const identifier = parsed.frontmatter.identifier ?? file.path.replace(/\.(md|mdx)$/i, "");
  const adrId = entityId("adr", [identifier, null]);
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
    createdAt: ctx.validFrom,
    updatedAt: ctx.verifiedAt,
    updatedBy: "fill:markdown",
  };
  addNode(ctx, "adr", adrId, vals, ev);
  addEdge(ctx, "documents", docId, adrId, ev);
}

function addGlossary(ctx: BuildCtx, file: MarkdownFile, parsed: ParsedMarkdown, docId: string): void {
  for (const term of parsed.glossaryTerms) {
    const identifier = slug(term.name);
    const termId = entityId("glossary-term", [identifier, null]);
    const ev = evFor(ctx, file, term.lineStart, term.lineEnd);
    const vals = {
      identifier,
      name: term.name,
      title: term.name,
      definition: term.definition,
      status: "active",
      context: file.path,
    };
    addNode(ctx, "glossary-term", termId, vals, ev);
    addEdge(ctx, "defines", docId, termId, ev);
  }
}

export function buildMarkdownBatch(repo: MarkdownRepo, validFrom: string, verifiedAt: string): FillFactBatch {
  const ctx: BuildCtx = { repo, validFrom, verifiedAt, facts: [], seenEdges: new Set() };
  for (const file of repo.files) {
    const parsed = parseMarkdown(file.path, file.content);
    const docId = addDocument(ctx, file, parsed);
    if (parsed.isAdr) addAdr(ctx, file, parsed, docId);
    addGlossary(ctx, file, parsed, docId);
  }
  return { producerId: PRODUCER_ID, commitSha: repo.commitSha, facts: ctx.facts };
}
