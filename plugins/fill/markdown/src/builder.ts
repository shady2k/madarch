import type * as F from "@madarch/contract-fill";
import { makeEvidence, type MarkdownFile, type MarkdownRepo } from "./files.ts";
import { parseMarkdown, type MarkdownAdrRules, type ParsedMarkdown, type ParsedSection } from "./parse.ts";

export type { MarkdownAdrRules };

const PRODUCER_ID = "markdown";
export interface MarkdownKinds {
  readonly document?: string;
  readonly adr: string;
  readonly file?: string;
  readonly repository?: string;
}
export interface MarkdownRelations {
  readonly documents: string;
  readonly describes: string;
}
export interface MarkdownDocKindRules {
  readonly kinds: readonly string[];
  readonly defaultKind: string;
  readonly patterns: readonly { readonly kind: string; readonly pattern: RegExp }[];
}
export interface MarkdownBuildOptions {
  readonly adrRules?: MarkdownAdrRules | undefined;
  readonly docKindRules?: MarkdownDocKindRules | undefined;
}
const MAX_CONTENT_LEN = 16000;
interface SourceAnchor {
  readonly ref: string;
  readonly kind: string;
  readonly adrRelation: string;
  readonly where?: { readonly path: string };
  readonly owner?: F.FillOwnerRef;
}
interface BuildCtx {
  readonly kinds: MarkdownKinds;
  readonly relations: MarkdownRelations;
  readonly adrRules?: MarkdownAdrRules | undefined;
  readonly docKindRules?: MarkdownDocKindRules | undefined;
  readonly repo: MarkdownRepo;
  readonly validFrom: string;
  readonly verifiedAt: string;
  readonly availableKinds?: ReadonlySet<string> | undefined;
  readonly intents: F.FillIntent[];
  readonly seenRelations: Set<string>;
}
const refFor = (kind: string, ...parts: readonly string[]): string => `${kind}:${parts.join(":")}`;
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
    adrRelation: ctx.relations.describes,
    where: { path: file.path },
    owner,
  };
}
function docKindOf(
  relPath: string,
  frontmatter: Readonly<Record<string, string>>,
  rules?: MarkdownDocKindRules,
): string | undefined {
  if (!rules) return undefined;
  const allowed = new Set(rules.kinds);
  const explicit = frontmatter.kind?.toLowerCase();
  if (explicit && allowed.has(explicit)) return explicit;
  const lower = relPath.toLowerCase();
  return rules.patterns.find((entry) => entry.pattern.test(lower))?.kind ?? rules.defaultKind;
}
const adrStatusOf = (rules: MarkdownAdrRules, raw?: string): string => {
  const allowed = new Set(rules.statuses);
  const v = raw?.trim().toLowerCase() ?? "";
  return allowed.has(v) ? v : rules.defaultStatus;
};
const sectionBody = (sections: readonly ParsedSection[], pattern: RegExp): string | undefined =>
  sections.find((s) => pattern.test(s.heading))?.body.trim() || undefined;
const addEntity = (
  ctx: BuildCtx,
  entityKind: string,
  ref: string,
  fields: Readonly<Record<string, string | number | readonly string[]>>,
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
  const kind = docKindOf(file.path, parsed.frontmatter, ctx.docKindRules);
  const vals = {
    identifier,
    sourceLineStart: sourceLineStartOf(file, parsed),
    ...(kind ? { kind } : {}),
    title: parsed.title,
    content,
    path: file.path,
    sourceRef: `${ctx.repo.commitSha}:${file.path}:1-${String(file.lines)}`,
    verifiedAt: ctx.verifiedAt,
  };
  addEntity(ctx, docKind, ref, vals, evFor(ctx, file));
  return { ref, kind: docKind, adrRelation: ctx.relations.documents };
}
const linkAdr = (ctx: BuildCtx, a: SourceAnchor | undefined, adrRef: string, ev: F.FillEvidence): void => {
  if (a) addRelation(ctx, a.adrRelation, a, adrRef, ctx.kinds.adr, ev);
};
function adrIdentifierOf(parsed: ParsedMarkdown, file: MarkdownFile): string {
  const fallback = file.path.replace(/\.(md|mdx)$/i, "");
  return parsed.identifier ?? parsed.frontmatter.identifier ?? fallback;
}
function adrStatusOfParsed(parsed: ParsedMarkdown, rules: MarkdownAdrRules): string {
  return adrStatusOf(rules, parsed.status ?? parsed.frontmatter.status);
}
function addAdr(
  ctx: BuildCtx,
  file: MarkdownFile,
  parsed: ParsedMarkdown,
  rules: MarkdownAdrRules,
  anchor?: SourceAnchor,
): void {
  const identifier = adrIdentifierOf(parsed, file);
  const [adrRef, ev] = [refFor(ctx.kinds.adr, identifier), evFor(ctx, file)];
  const fallback = parsed.body.split(/\n\s*\n/)[0]?.trim() || parsed.title;
  const f = rules.fields;
  const vals = {
    [f.identifier]: identifier,
    [f.title]: parsed.title,
    [f.status]: adrStatusOfParsed(parsed, rules),
    [f.context]: sectionBody(parsed.sections, rules.sectionPatterns.context) ?? fallback,
    [f.decision]: sectionBody(parsed.sections, rules.sectionPatterns.decision) ?? fallback,
    [f.consequences]: sectionBody(parsed.sections, rules.sectionPatterns.consequences) ?? "",
    [f.date]: parsed.frontmatter.date ?? ctx.verifiedAt.slice(0, 10),
    [f.tags]: [...rules.defaultTags],
  };
  addEntity(ctx, ctx.kinds.adr, adrRef, vals, ev);
  linkAdr(ctx, anchor, adrRef, ev);
}
export function buildMarkdownBatch(
  repo: MarkdownRepo,
  kinds: MarkdownKinds,
  relations: MarkdownRelations,
  validFrom: string,
  verifiedAt: string,
  availableKinds?: ReadonlySet<string>,
  options?: MarkdownBuildOptions,
): F.FillBatch {
  const ctx: BuildCtx = {
    kinds,
    relations,
    adrRules: options?.adrRules,
    docKindRules: options?.docKindRules,
    repo,
    validFrom,
    verifiedAt,
    availableKinds,
    intents: [],
    seenRelations: new Set(),
  };
  const docKind = docAvailable(ctx);
  for (const file of repo.files) {
    const parsed = parseMarkdown(file.path, file.content, ctx.adrRules);
    const anchor = docKind ? addDocument(ctx, file, parsed, docKind) : fileAnchor(ctx, file);
    if (parsed.isAdr && ctx.adrRules) addAdr(ctx, file, parsed, ctx.adrRules, anchor);
  }
  return { producerId: PRODUCER_ID, commitSha: repo.commitSha, intents: ctx.intents };
}
