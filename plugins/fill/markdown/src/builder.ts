import type * as F from "@madarch/contract-fill";
import { makeEvidence, type MarkdownFile, type MarkdownRepo } from "./files.ts";
import { parseMarkdown, type ParsedMarkdown, type ParsedSection } from "./parse.ts";

const PRODUCER_ID = "markdown";
export interface MarkdownKinds {
  readonly document?: string;
  readonly adr: string;
  readonly term: string;
  readonly file?: string;
  readonly repository?: string;
}
const DOC_KINDS = new Set(["overview", "guide", "runbook", "note"]);
const ADR_STATUSES = new Set(["proposed", "accepted", "superseded", "deprecated", "rejected"]);
const MAX_CONTENT_LEN = 16000;
interface SourceAnchor {
  readonly ref: string;
  readonly kind: string;
  readonly adrRelation: string;
  readonly where?: Readonly<Record<string, unknown>>;
  readonly owner?: F.FillOwnerRef;
}
interface BuildCtx {
  readonly kinds: MarkdownKinds;
  readonly repo: MarkdownRepo;
  readonly validFrom: string;
  readonly verifiedAt: string;
  readonly availableKinds?: ReadonlySet<string> | undefined;
  readonly intents: F.FillIntent[];
  readonly seenRelations: Set<string>;
}
const refFor = (kind: string, ...parts: readonly string[]): string => `${kind}:${parts.join(":")}`;
const slug = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9а-яё]+/gi, "-")
    .replace(/^-+|-+$/g, "") || "item";
const docAvailable = (ctx: BuildCtx): string | undefined =>
  ctx.kinds.document && (!ctx.availableKinds || ctx.availableKinds.has(ctx.kinds.document))
    ? ctx.kinds.document
    : undefined;
function fileAnchor(ctx: BuildCtx, file: MarkdownFile): SourceAnchor | undefined {
  const { file: fk, repository: rk } = ctx.kinds;
  if (!fk || !rk || !ctx.availableKinds?.has(fk) || !ctx.availableKinds.has(rk)) return;
  const owner = { ref: refFor(rk, ctx.repo.sourceName), kind: rk, where: { name: ctx.repo.sourceName } };
  return {
    ref: refFor(fk, ctx.repo.sourceName, file.path),
    kind: fk,
    adrRelation: "describes",
    where: { path: file.path },
    owner,
  };
}
function docKindOf(relPath: string, frontmatter: Readonly<Record<string, string>>): string {
  const explicit = frontmatter.kind?.toLowerCase();
  if (explicit && DOC_KINDS.has(explicit)) return explicit;
  const lower = relPath.toLowerCase();
  if (/(readme|overview|index)\.(md|mdx)$/.test(lower)) return "overview";
  if (/(runbook|ops|incident)/.test(lower)) return "runbook";
  return /(guide|docs\/|contributing)/.test(lower) ? "guide" : "note";
}
const adrStatusOf = (raw?: string): string => {
  const v = raw?.trim().toLowerCase() ?? "";
  return ADR_STATUSES.has(v) ? v : "proposed";
};
const sectionBody = (sections: readonly ParsedSection[], pattern: RegExp): string | undefined =>
  sections.find((s) => pattern.test(s.heading))?.body.trim() || undefined;
const addEntity = (
  ctx: BuildCtx,
  entityKind: string,
  ref: string,
  fields: Record<string, unknown>,
  ev: F.FillEvidence,
): void => {
  ctx.intents.push({ intent: "entity", ref, entityKind, fields, evidence: ev, validFrom: ctx.validFrom });
};
function addRelation(
  ctx: BuildCtx,
  relationType: string,
  from: SourceAnchor | undefined,
  toRef: string,
  toKind: string,
  ev: F.FillEvidence,
): void {
  if (!from || from.ref === toRef) return;
  const key = `${relationType}|${from.ref}|${toRef}`;
  if (ctx.seenRelations.has(key)) return;
  ctx.seenRelations.add(key);
  ctx.intents.push({
    intent: "relation",
    relationType,
    fromRef: from.ref,
    fromKind: from.kind,
    ...(from.where ? { fromWhere: from.where } : {}),
    ...(from.owner ? { fromOwner: from.owner } : {}),
    toRef,
    toKind,
    evidence: ev,
    validFrom: ctx.validFrom,
  });
}
const evFor = (ctx: BuildCtx, file: MarkdownFile, lineStart = 1, lineEnd = file.lines): F.FillEvidence =>
  makeEvidence(ctx.repo.sourceName, file.path, lineStart, lineEnd, ctx.repo.commitSha, file.digest, ctx.verifiedAt);
function sourceLineStartOf(file: MarkdownFile, parsed: ParsedMarkdown): number {
  const body = file.content
    .split("\n")
    .slice(parsed.bodyStartLine - 1)
    .join("\n");
  const leading = body.slice(0, body.length - body.trimStart().length);
  return parsed.bodyStartLine + leading.split("\n").length - 1;
}
function addDocument(ctx: BuildCtx, file: MarkdownFile, parsed: ParsedMarkdown, docKind: string): SourceAnchor {
  const identifier = parsed.frontmatter.identifier ?? file.path.replace(/\.(md|mdx)$/i, "");
  const ref = refFor(docKind, identifier);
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
  addEntity(ctx, docKind, ref, vals, evFor(ctx, file));
  return { ref, kind: docKind, adrRelation: "documents" };
}
const linkAdr = (ctx: BuildCtx, a: SourceAnchor | undefined, adrRef: string, ev: F.FillEvidence): void => {
  if (a) addRelation(ctx, a.adrRelation, a, adrRef, ctx.kinds.adr, ev);
};
function adrIdentifierOf(parsed: ParsedMarkdown, file: MarkdownFile): string {
  const fallback = file.path.replace(/\.(md|mdx)$/i, "");
  return parsed.identifier ?? parsed.frontmatter.identifier ?? fallback;
}
function adrStatusOfParsed(parsed: ParsedMarkdown): string {
  return adrStatusOf(parsed.status ?? parsed.frontmatter.status);
}
function addAdr(ctx: BuildCtx, file: MarkdownFile, parsed: ParsedMarkdown, anchor?: SourceAnchor): void {
  const identifier = adrIdentifierOf(parsed, file);
  const [adrRef, ev] = [refFor(ctx.kinds.adr, identifier), evFor(ctx, file)];
  const fallback = parsed.body.split(/\n\s*\n/)[0]?.trim() || parsed.title;
  const vals = {
    identifier,
    title: parsed.title,
    status: adrStatusOfParsed(parsed),
    context: sectionBody(parsed.sections, /^(context|контекст|problem|проблема)/i) ?? fallback,
    decision: sectionBody(parsed.sections, /^(decision|решение)/i) ?? fallback,
    consequences: sectionBody(parsed.sections, /^(consequences|последствия|trade-?offs)/i) ?? "",
    date: parsed.frontmatter.date ?? ctx.verifiedAt.slice(0, 10),
    tags: ["adr"],
  };
  addEntity(ctx, ctx.kinds.adr, adrRef, vals, ev);
  linkAdr(ctx, anchor, adrRef, ev);
}
function addGlossary(ctx: BuildCtx, file: MarkdownFile, parsed: ParsedMarkdown, anchor?: SourceAnchor): void {
  for (const term of parsed.glossaryTerms) {
    const identifier = slug(term.name);
    const termRef = refFor(ctx.kinds.term, identifier);
    const ev = evFor(ctx, file, term.lineStart, term.lineEnd);
    const vals = { identifier, name: term.name, definition: term.definition, status: "active", context: file.path };
    addEntity(ctx, ctx.kinds.term, termRef, vals, ev);
    addRelation(ctx, "defines", anchor, termRef, ctx.kinds.term, ev);
  }
}
export function buildMarkdownBatch(
  repo: MarkdownRepo,
  kinds: MarkdownKinds,
  validFrom: string,
  verifiedAt: string,
  availableKinds?: ReadonlySet<string>,
): F.FillBatch {
  const ctx: BuildCtx = { kinds, repo, validFrom, verifiedAt, availableKinds, intents: [], seenRelations: new Set() };
  const docKind = docAvailable(ctx);
  for (const file of repo.files) {
    const parsed = parseMarkdown(file.path, file.content);
    const anchor = docKind ? addDocument(ctx, file, parsed, docKind) : fileAnchor(ctx, file);
    if (parsed.isAdr) addAdr(ctx, file, parsed, anchor);
    addGlossary(ctx, file, parsed, anchor);
  }
  return { producerId: PRODUCER_ID, commitSha: repo.commitSha, intents: ctx.intents };
}
