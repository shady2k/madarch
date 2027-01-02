import { sourceExcerptOperation, type SourceExcerptInput } from "@madarch/contract-source";
import { useEffect, useRef, useState, type ReactElement } from "react";
import {
  createRequestId,
  jsonObject,
  record,
  targetHref,
  type JsonObject,
  type JsonValue,
  type UiAlertProps,
  type UiBadgeProps,
  type UiButtonProps,
  type UiComponentContext,
  type UiDisclosureProps,
  type UiObjectModel,
  type UiPageHeaderProps,
  type UiRadioGroupProps,
} from "@madarch/contract-ui";
import { readableRelationTarget } from "./relations.ts";
import { t } from "./messages.ts";

export interface FragmentAddress {
  readonly field: string;
  readonly step?: string;
  readonly fragmentId?: string;
  readonly order?: number;
  readonly text?: string;
  readonly label?: string;
}

const isJsonArray = (value: JsonValue | undefined): value is readonly JsonValue[] => Array.isArray(value);

const isAbsent = (value: JsonValue | undefined) => value === undefined || value === null;
const nonBlank = (value: JsonValue | undefined): value is string =>
  typeof value === "string" && value.trim().length > 0;
const isHex64 = (value: JsonValue | undefined): value is string =>
  typeof value === "string" && /^[a-f\d]{64}$/i.test(value);

function matchFragmentId(storedId: JsonValue | undefined, wanted: string | undefined, field: string): boolean {
  if (wanted === undefined) return storedId === undefined;
  return storedId === undefined ? wanted === field : storedId === wanted;
}

const storedFragmentId = (statement: JsonObject) => statement.fragmentId ?? statement.fragmentStepId ?? undefined;
const matchesAddress = (row: JsonObject, stmt: JsonObject, addr: FragmentAddress) =>
  (stmt.fragmentField ?? row.blockId) === addr.field &&
  matchFragmentId(storedFragmentId(stmt), addr.fragmentId ?? addr.step, addr.field);

function matches(raw: JsonValue | undefined, address?: FragmentAddress): boolean {
  const row = jsonObject(raw);
  const statement = jsonObject(row?.statement);
  if (!row || !statement) return false;
  if (!address) return isAbsent(statement.fragmentField) && storedFragmentId(statement) === undefined;
  return matchesAddress(row, statement, address);
}

function safeHttpUrl(raw: JsonValue | undefined): string | undefined {
  if (!nonBlank(raw)) return undefined;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.href : undefined;
  } catch {
    return undefined;
  }
}

function formatEvidencePath(evidence: JsonObject): string | undefined {
  if (typeof evidence.path !== "string") return undefined;
  if (typeof evidence.lineStart !== "number") return evidence.path;
  const start = `${evidence.path}:${String(evidence.lineStart)}`;
  return typeof evidence.lineEnd === "number" && evidence.lineEnd !== evidence.lineStart
    ? `${start}–${String(evidence.lineEnd)}`
    : start;
}

const fallbackSourceLabel = (g?: JsonObject) =>
  nonBlank(g?.targetLabel) ? g.targetLabel : nonBlank(g?.toId) ? g.toId : undefined;

type ResolvedGroundKind = "file" | "external" | "decision" | "quote";

function parseResolvedKind(value: JsonValue | undefined): ResolvedGroundKind | undefined {
  return value === "file" || value === "external" || value === "decision" || value === "quote" ? value : undefined;
}

const rawSourceLabel = (
  resolvedKind: ResolvedGroundKind | undefined,
  resolvedEvidence: JsonObject | undefined,
): string | undefined => {
  if (resolvedKind === "file") return resolvedEvidence ? formatEvidencePath(resolvedEvidence) : undefined;
  if (resolvedKind === "external") return safeHttpUrl(resolvedEvidence?.url);
  if (resolvedKind === "quote") return optionalStr(resolvedEvidence?.text);
  return undefined;
};

function sourceLabelForKind(
  ground: JsonObject | undefined,
  resolvedKind: ResolvedGroundKind | undefined,
  resolvedEvidence: JsonObject | undefined,
): string | undefined {
  return rawSourceLabel(resolvedKind, resolvedEvidence) ?? fallbackSourceLabel(ground);
}

interface SourceApprovalBinding {
  readonly sourceId: string;
  readonly sourceLocator: string;
  readonly sourceDigest: string;
}

interface ExpectedApprovalPayload extends SourceApprovalBinding {
  readonly entityId: string;
  readonly fragmentField: string;
  readonly fragmentId: string;
  readonly fragmentDigest: string;
  readonly statementVersion: number;
}

interface FragmentSource {
  readonly label: string;
  readonly resolvedKind?: ResolvedGroundKind;
  readonly targetId?: string;
  readonly filePath?: string;
  readonly href?: string;
  readonly url?: string;
  readonly quote?: string;
  readonly quoteAuthor?: string;
  readonly quoteContext?: string;
  readonly quoteReportedBy?: string;
  readonly approvalBinding?: SourceApprovalBinding;
  readonly excerpt?: SourceExcerptInput;
}

const citationStatementId = (row: JsonValue | undefined) => jsonObject(jsonObject(row)?.statement)?.id;

function buildExcerpt(evidence: JsonObject | undefined, targetId: string, row: JsonValue | undefined) {
  const statementId = citationStatementId(row);
  if (typeof evidence?.path !== "string" || typeof evidence.commitSha !== "string" || typeof statementId !== "string") {
    return undefined;
  }
  return { path: evidence.path, commitSha: evidence.commitSha, sourceId: targetId, statementId };
}

function parseApprovalBinding(
  raw: JsonValue | undefined,
  resolvedKind: ResolvedGroundKind,
): SourceApprovalBinding | undefined {
  const b = jsonObject(raw);
  if (!b || !nonBlank(b.sourceId) || !nonBlank(b.sourceLocator) || !isHex64(b.sourceDigest)) return undefined;
  if (!b.sourceLocator.startsWith(`${resolvedKind}:`)) return undefined;
  return { sourceId: b.sourceId, sourceLocator: b.sourceLocator, sourceDigest: b.sourceDigest.toLowerCase() };
}

const optionalStr = (value: JsonValue | undefined): string | undefined => (nonBlank(value) ? value : undefined);

function externalExtras(resolvedEvidence: JsonObject | undefined): Partial<FragmentSource> {
  const url = safeHttpUrl(resolvedEvidence?.url);
  const quote = optionalStr(resolvedEvidence?.quote);
  return { ...(url ? { url } : {}), ...(quote ? { quote } : {}) };
}

function fileExtras(
  resolvedEvidence: JsonObject | undefined,
  targetId: string | undefined,
  row: JsonValue | undefined,
): Partial<FragmentSource> {
  const excerpt = targetId ? buildExcerpt(resolvedEvidence, targetId, row) : undefined;
  return excerpt ? { excerpt } : {};
}

const QUOTE_EXTRA_FIELDS = [
  ["text", "quote"],
  ["author", "quoteAuthor"],
  ["context", "quoteContext"],
  ["reportedBy", "quoteReportedBy"],
] as const;

function quoteExtras(resolvedEvidence: JsonObject | undefined): Partial<FragmentSource> {
  const out: Partial<Record<(typeof QUOTE_EXTRA_FIELDS)[number][1], string>> = {};
  for (const [srcKey, dstKey] of QUOTE_EXTRA_FIELDS) {
    const value = optionalStr(resolvedEvidence?.[srcKey]);
    if (value) out[dstKey] = value;
  }
  return out;
}

function resolvedSourceExtras(
  resolvedKind: ResolvedGroundKind,
  resolvedEvidence: JsonObject | undefined,
  targetId: string | undefined,
  row: JsonValue | undefined,
): Partial<FragmentSource> {
  if (resolvedKind === "external") return externalExtras(resolvedEvidence);
  if (resolvedKind === "file") return fileExtras(resolvedEvidence, targetId, row);
  if (resolvedKind === "quote") return quoteExtras(resolvedEvidence);
  return {};
}

function describeResolvedSource(
  ground: JsonObject | undefined,
  resolvedKind: ResolvedGroundKind,
  resolvedEvidence: JsonObject | undefined,
  label: string,
  row: JsonValue | undefined,
): FragmentSource {
  const targetId = optionalStr(ground?.toId);
  const approvalBinding = parseApprovalBinding(ground?.approvalBinding, resolvedKind);
  return {
    label,
    resolvedKind,
    ...(targetId ? { targetId } : {}),
    ...(approvalBinding ? { approvalBinding } : {}),
    ...resolvedSourceExtras(resolvedKind, resolvedEvidence, targetId, row),
  };
}

function describeSource(raw: JsonValue | undefined, row: JsonValue | undefined): FragmentSource | undefined {
  const ground = jsonObject(raw);
  const resolvedKind = parseResolvedKind(ground?.resolvedKind);
  const resolvedEvidence = jsonObject(ground?.resolvedEvidence);
  const label = sourceLabelForKind(ground, resolvedKind, resolvedEvidence);
  if (!label) return undefined;
  // Build display fields and approvalBinding strictly from the server-resolved variant.
  if (resolvedKind) return describeResolvedSource(ground, resolvedKind, resolvedEvidence, label, row);
  const targetId = optionalStr(ground?.toId);
  return targetId ? { label, targetId } : { label };
}

function rowSources(row: JsonObject): FragmentSource[] {
  const grounds = row.grounds;
  if (!isJsonArray(grounds)) return [];
  return grounds.flatMap((ground) => {
    if (jsonObject(ground)?.redacted === true) return [];
    const source = describeSource(ground, row);
    return source ? [source] : [];
  });
}

function fragmentSources(rows: readonly JsonObject[], address?: FragmentAddress): FragmentSource[] {
  const sources = new Map<string, FragmentSource>();
  for (const row of rows) {
    if (!matches(row, address)) continue;
    for (const source of rowSources(row)) sources.set(JSON.stringify(source), source);
  }
  return [...sources.values()];
}

type VerificationStatus = "verified" | "grounded" | "quote-basis" | "needs-review" | "ungrounded";

function matchingStatements(rows: readonly JsonObject[], address: FragmentAddress): readonly JsonObject[] {
  return rows.flatMap((raw) => {
    if (!matches(raw, address)) return [];
    const stmt = jsonObject(jsonObject(raw)?.statement);
    return stmt ? [stmt] : [];
  });
}

const isStaleStatement = (s: JsonObject) =>
  s.acceptance === "needs-review" || s.freshness === "stale" || s.acceptance === "rejected";

function sourceMatchesBinding(src: FragmentSource, b: JsonObject): boolean {
  const ab = src.approvalBinding;
  return Boolean(
    ab &&
    typeof b.sourceId === "string" &&
    typeof b.sourceLocator === "string" &&
    isHex64(b.sourceDigest) &&
    ab.sourceId === b.sourceId &&
    ab.sourceLocator === b.sourceLocator &&
    ab.sourceDigest === b.sourceDigest.toLowerCase(),
  );
}

const fragmentDigestMatches = (stored: string, stmtDigest: JsonValue | undefined): boolean =>
  !isHex64(stmtDigest) || stored.toLowerCase() === stmtDigest.toLowerCase();

const bindingIdentityMatches = (b: JsonObject, ownerId: string, address: FragmentAddress): boolean =>
  b.entityId === ownerId &&
  b.fragmentField === address.field &&
  b.fragmentId === (address.fragmentId ?? address.step ?? address.field);

function bindingMatchesPair(
  s: JsonObject,
  ownerRef: UiObjectModel["ref"],
  address: FragmentAddress,
  sources: readonly FragmentSource[],
): boolean {
  const b = jsonObject(s.ownerApprovalBinding);
  if (!b || !isHex64(b.fragmentDigest)) return false;
  return (
    bindingIdentityMatches(b, ownerRef.id, address) &&
    fragmentDigestMatches(b.fragmentDigest, s.fragmentDigest) &&
    sources.some((src) => sourceMatchesBinding(src, b))
  );
}

const validStmtVersion = (v: JsonValue | undefined): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 1;
function readStatementAnchor(statement: JsonObject) {
  const field = statement.fragmentField;
  const fragId = statement.fragmentId ?? statement.fragmentStepId ?? field;
  const digest = statement.fragmentDigest;
  if (!nonBlank(field) || !nonBlank(fragId) || !isHex64(digest) || !validStmtVersion(statement.version))
    return undefined;
  return { field, fragId, digest: digest.toLowerCase(), version: statement.version };
}
function buildExpectedApproval(
  ownerRef: UiObjectModel["ref"],
  statement: JsonObject,
  source: FragmentSource,
): ExpectedApprovalPayload | undefined {
  const ab = source.approvalBinding;
  const anchor = readStatementAnchor(statement);
  if (!ab || !anchor) return undefined;
  return {
    entityId: ownerRef.id,
    fragmentField: anchor.field,
    fragmentId: anchor.fragId,
    fragmentDigest: anchor.digest,
    sourceId: ab.sourceId,
    sourceLocator: ab.sourceLocator,
    sourceDigest: ab.sourceDigest,
    statementVersion: anchor.version,
  };
}

const isVerifiedStatement = (
  s: JsonObject,
  ownerRef: UiObjectModel["ref"],
  address: FragmentAddress,
  sources: readonly FragmentSource[],
) =>
  s.acceptance === "accepted" &&
  s.ownerApproved === true &&
  s.freshness === "fresh" &&
  bindingMatchesPair(s, ownerRef, address, sources);

const isUnverifiedQuoteOnly = (s: JsonObject, sources: readonly FragmentSource[]): boolean =>
  sources.every((src) => src.resolvedKind === "quote") && (s.support === "unverified" || s.support === undefined);

function verificationStatus(
  rows: readonly JsonObject[],
  ownerRef: UiObjectModel["ref"],
  address: FragmentAddress,
  sources: readonly FragmentSource[],
): { readonly status: VerificationStatus; readonly statement?: JsonObject } {
  const statement = matchingStatements(rows, address)[0];
  if (!statement || !sources.length) return { status: "ungrounded" };
  if (isStaleStatement(statement)) return { status: "needs-review", statement };
  if (isVerifiedStatement(statement, ownerRef, address, sources)) return { status: "verified", statement };
  if (statement.acceptance === "accepted") return { status: "needs-review", statement };
  if (isUnverifiedQuoteOnly(statement, sources)) return { status: "quote-basis", statement };
  return { status: "grounded", statement };
}

function CitationExcerpt({
  context,
  source,
}: {
  readonly context: UiComponentContext;
  readonly source: FragmentSource;
}) {
  const [content, setContent] = useState<string>();
  const Button = context.component<UiButtonProps>("ui.button");
  const File = context.component("ui.file-card");
  const open = async () => {
    if (!source.excerpt) return;
    const result = await sourceExcerptOperation.call(context, source.excerpt, context.signal).catch(() => "");
    setContent(result);
  };
  return (
    <>
      <Button
        variant="link"
        size="content"
        onClick={() => {
          void open();
        }}
      >
        {source.label}
      </Button>
      {content ? <File path={source.label} content={content} /> : content === "" ? t("no-fragment-evidence") : null}
    </>
  );
}

const canLoadExcerpt = (context: UiComponentContext, source: FragmentSource) =>
  Boolean(
    source.excerpt &&
    context.hasReactComponent?.("ui.file-card") &&
    context.operations.some(({ name }) => name === sourceExcerptOperation.name),
  );

function SourceWithQuote({
  context,
  label,
  href,
  quote,
}: {
  readonly context: UiComponentContext;
  readonly label: string;
  readonly href?: string | undefined;
  readonly quote?: string | undefined;
}) {
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <div className="flex flex-col gap-1">
      {href ? (
        <Button variant="link" size="content" href={href}>
          {label}
        </Button>
      ) : (
        <span>{label}</span>
      )}
      {quote ? <p className="m-0 text-small text-muted">{quote}</p> : null}
    </div>
  );
}

function findPathCollectionOps(operations: UiComponentContext["operations"]) {
  return operations.filter(
    (op) =>
      op.entityKind &&
      op.collection?.detail &&
      op.collection.titleField === "path" &&
      Boolean(op.collection.fieldKeys?.includes("bytes")),
  );
}

function readRowField(row: object, field: string): string | undefined {
  const rec = record(row);
  const direct = rec?.[field];
  if (typeof direct === "string" && direct) return direct;
  const nested = record(rec?.entity)?.[field];
  return typeof nested === "string" && nested ? nested : undefined;
}

function extractListRows(response: object | undefined): readonly object[] {
  const res = record(response);
  if (!res) return [];
  for (const key of ["items", "rows", "entities"]) {
    const rows = res[key];
    if (Array.isArray(rows))
      return rows.flatMap((row) => {
        const checked = record(row);
        return checked ? [checked] : [];
      });
  }
  return [];
}

interface PathMatch {
  readonly entityKind: string;
  readonly id: string;
}

function readDetailIdField(collection: NonNullable<UiComponentContext["operations"][number]["collection"]>): string {
  const detail = record(collection.detail);
  return typeof detail?.idField === "string" ? detail.idField : "id";
}

async function lookupPathMatch(
  context: UiComponentContext,
  op: UiComponentContext["operations"][number],
  filePath: string,
): Promise<PathMatch | undefined> {
  const { entityKind, collection } = op;
  if (!entityKind || !collection) return undefined;
  const pathField = collection.titleField ?? "path";
  const fields = { [pathField]: filePath };
  const raw = op.entityType
    ? await context.invoke("graph.search", { type: op.entityType, fields, offset: 0, limit: 1 }, context.signal)
    : await context.invoke(op.name, { where: fields, limit: 1 }, context.signal);
  const hit = extractListRows(record(raw)).find((row) => readRowField(row, pathField) === filePath);
  const id = hit ? readRowField(hit, readDetailIdField(collection)) : undefined;
  return id ? { entityKind, id } : undefined;
}

export async function resolveFileHrefByPath(
  context: UiComponentContext,
  filePath: string,
): Promise<string | undefined> {
  const ops = findPathCollectionOps(context.operations);
  if (!ops.length) return undefined;
  const results = await Promise.allSettled(ops.map((op) => lookupPathMatch(context, op, filePath)));
  const best = results
    .filter((r): r is PromiseFulfilledResult<PathMatch | undefined> => r.status === "fulfilled")
    .map((r) => r.value)
    .find((v): v is PathMatch => v !== undefined);
  return best ? targetHref({ kind: "object", ref: { entityKind: best.entityKind, id: best.id } }) : undefined;
}

function EvidenceFileLink({
  context,
  label,
  filePath,
}: {
  readonly context: UiComponentContext;
  readonly label: string;
  readonly filePath: string;
}) {
  const [href, setHref] = useState<string>();
  useEffect(() => {
    let cancelled = false;
    void resolveFileHrefByPath(context, filePath).then((next) => {
      if (!cancelled && next) setHref(next);
    });
    return () => {
      cancelled = true;
    };
  }, [context, filePath]);
  return <SourceWithQuote context={context} label={label} href={href} />;
}

function resolveDirectHref(context: UiComponentContext, source: FragmentSource): string | undefined {
  if (source.href) return source.href;
  const ref = source.targetId ? readableRelationTarget(context.operations, source.targetId) : undefined;
  return ref ? targetHref({ kind: "object", ref }) : undefined;
}

const RAW_AGENT_ID = /^(?:(?:principal|agent)[-_])?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function reportedByText(agent: string): string {
  const trimmed = agent.trim();
  if (!trimmed || RAW_AGENT_ID.test(trimmed)) return t("fragment-quote-reported-by-unknown");
  return t("fragment-quote-reported-by", { agent: trimmed });
}

export const quoteAttribution = ({ quoteAuthor }: FragmentSource) =>
  quoteAuthor ? t("fragment-quote-attribution", { author: quoteAuthor }) : undefined;

function QuoteSource({ context, source }: { readonly context: UiComponentContext; readonly source: FragmentSource }) {
  const Button = context.component<UiButtonProps>("ui.button");
  const href = resolveDirectHref(context, source);
  const text = source.quote ?? source.label;
  return (
    <div className="flex w-full flex-col gap-1.5" data-source-kind="quote">
      <div className="text-small font-semibold text-ink">{t("fragment-quote-heading")}</div>
      {source.quoteAuthor ? (
        <span className="text-caption text-secondary" data-quote-author="">
          {quoteAttribution(source)}
        </span>
      ) : null}
      <blockquote className="m-0 border-s-2 border-[var(--quote-border)] ps-3 text-small whitespace-pre-wrap text-ink">
        {text}
      </blockquote>
      {source.quoteReportedBy ? (
        <span className="text-caption text-secondary" data-quote-reported-by="">
          {reportedByText(source.quoteReportedBy)}
        </span>
      ) : null}
      {href ? (
        <Button variant="link" size="content" href={href} className="self-start">
          {t("fragment-open-quote")}{" "}
          <span aria-hidden="true" className="text-secondary">
            ↗
          </span>
        </Button>
      ) : null}
    </div>
  );
}

function resolveStandardSourceLink(context: UiComponentContext, source: FragmentSource): ReactElement {
  const href = resolveDirectHref(context, source);
  if (href) return <SourceWithQuote context={context} label={source.label} href={href} />;
  if (source.resolvedKind === "file" && source.filePath)
    return <EvidenceFileLink context={context} label={source.label} filePath={source.filePath} />;
  return <SourceWithQuote context={context} label={source.label} />;
}

function SourceLink({ context, source }: { readonly context: UiComponentContext; readonly source: FragmentSource }) {
  if (source.resolvedKind === "quote") return <QuoteSource context={context} source={source} />;
  if (source.resolvedKind === "external" && source.url)
    return <SourceWithQuote context={context} label={source.label} href={source.url} quote={source.quote} />;
  if (source.resolvedKind === "file" && canLoadExcerpt(context, source))
    return <CitationExcerpt context={context} source={source} />;
  return resolveStandardSourceLink(context, source);
}

function FragmentEvidence({
  context,
  sources,
  label = t("fragment-evidence"),
  collapsible = true,
}: {
  readonly context: UiComponentContext;
  readonly sources: readonly FragmentSource[];
  readonly label?: string;
  readonly collapsible?: boolean;
}) {
  const body = sources.length ? (
    <ul>
      {sources.map((source) => (
        <li key={JSON.stringify(source)} className="flex flex-col items-start gap-1">
          <SourceLink context={context} source={source} />
        </li>
      ))}
    </ul>
  ) : (
    t("no-fragment-evidence")
  );
  if (!collapsible && !context.hasReactComponent?.("ui.disclosure")) return body;
  const Disclosure = context.component<UiDisclosureProps>("ui.disclosure");
  return (
    <Disclosure appearance="plain" label={label} collapsible={collapsible} defaultOpen>
      {body}
    </Disclosure>
  );
}

export function recordQuoteSource(row: JsonObject | undefined) {
  return row && rowSources(row).find((source) => source.resolvedKind === "quote");
}

export function findFragmentStatement(rows: readonly JsonObject[], statementId: string) {
  return rows.find((row) => citationStatementId(row) === statementId);
}

export function RecordEvidence({
  context,
  row,
}: {
  readonly context: UiComponentContext;
  readonly row: JsonObject | undefined;
}): ReactElement | null {
  if (!row) return null;
  const sources = rowSources(row);
  return sources.length ? (
    <FragmentEvidence context={context} sources={sources} label={t("card-sources")} collapsible={false} />
  ) : null;
}

function statementTextAlreadyDisplayed(row: JsonObject, text: string, fields: readonly FragmentAddress[]): boolean {
  const normalize = (value: string) => value.replace(/\s+/g, " ").trim();
  const copy = normalize(text);
  const preview = copy.replace(/(?:…|\.{3})$/, "").trimEnd();
  return fields.some((field) => {
    if (!field.text || !matches(row, field)) return false;
    const displayed = normalize(field.text);
    return displayed === copy || (preview.length > 0 && preview !== copy && displayed.startsWith(preview));
  });
}

export function InlineQuotedStatements({
  context,
  rows,
  displayedFields,
}: {
  readonly context: UiComponentContext;
  readonly rows: readonly JsonObject[];
  readonly displayedFields: readonly FragmentAddress[];
}) {
  return rows.map((row) => {
    const statement = jsonObject(row.statement);
    const id = optionalStr(statement?.id);
    const text = optionalStr(statement?.text);
    const quotes = rowSources(row).filter((source) => source.resolvedKind === "quote");
    if (!id || !text || !quotes.length) return null;
    const showText = !statementTextAlreadyDisplayed(row, text, displayedFields);
    return (
      <section key={id} className="flex flex-col gap-2 border-t border-line pt-3" data-region="quoted-statement">
        {showText ? (
          <>
            <div className="font-semibold text-ink">{t("card-statement")}</div>
            <p className="m-0 whitespace-pre-wrap text-ink">{text}</p>
          </>
        ) : null}
        {quotes.map((source) => (
          <QuoteSource key={JSON.stringify(source)} context={context} source={source} />
        ))}
      </section>
    );
  });
}

export function CardEvidence({
  context,
  model,
}: {
  readonly context: UiComponentContext;
  readonly model: UiObjectModel;
}): ReactElement | null {
  const sources = fragmentSources(model.fragmentStatements ?? []).filter((source) => source.resolvedKind !== "quote");
  return sources.length ? <FragmentEvidence context={context} sources={sources} label={t("card-sources")} /> : null;
}

export interface ParsedFragmentReference {
  readonly href: string;
  readonly entityKind: string;
  readonly id: string;
  readonly label: string;
  readonly surface?: string | undefined;
  readonly occurrence?: number | undefined;
  readonly entityLabel?: string | undefined;
  readonly description?: string | undefined;
  readonly role: boolean;
}

const optText = (v: JsonValue | undefined): string | undefined =>
  typeof v === "string" && v.trim() ? v.trim() : undefined;
const optOcc = (v: JsonValue | undefined): number | undefined =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : undefined;

function parseReference(raw: JsonValue): ParsedFragmentReference | undefined {
  const link = jsonObject(raw);
  const ref = jsonObject(link?.ref);
  if (typeof ref?.entityKind !== "string" || typeof ref.id !== "string" || typeof link?.label !== "string") return;
  return {
    href: targetHref({ kind: "object", ref: { entityKind: ref.entityKind, id: ref.id } }),
    entityKind: ref.entityKind,
    id: ref.id,
    label: link.label,
    surface: optText(link.surface),
    occurrence: optOcc(link.occurrence),
    entityLabel: optText(link.entityLabel),
    description: optText(link.description),
    role: link.role === true,
  };
}

const refEntryKey = (link: ParsedFragmentReference): string =>
  `${link.href}::${link.surface ?? ""}::${String(link.occurrence ?? "")}`;

export function fragmentReferences(rows: readonly JsonObject[], address: FragmentAddress): ParsedFragmentReference[] {
  const links = new Map<string, ParsedFragmentReference>();
  for (const row of rows) {
    const references = matches(row, address) ? jsonObject(row)?.references : undefined;
    if (!isJsonArray(references)) continue;
    for (const raw of references) {
      const link = parseReference(raw);
      if (link) links.set(refEntryKey(link), link);
    }
  }
  return [...links.values()];
}

function MentionRow({
  context,
  item,
}: {
  readonly context: UiComponentContext;
  readonly item: ParsedFragmentReference;
}) {
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <li className="border-t border-line py-2.5" data-mention-id={item.id}>
      <div className="flex items-baseline justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-baseline gap-2">
          {item.entityLabel ? <small className="text-micro text-secondary">{item.entityLabel}</small> : null}
          <Button variant="link" size="content" href={item.href} className="font-medium text-ink">
            {item.label}
          </Button>
        </div>
        <span aria-hidden="true" className="text-secondary">
          ↗
        </span>
      </div>
      {item.description ? <p className="m-0 mt-1 text-small text-secondary">{item.description}</p> : null}
    </li>
  );
}

function FragmentReferences({
  context,
  model,
  address,
}: {
  context: UiComponentContext;
  model: UiObjectModel;
  address: FragmentAddress;
}) {
  const rawLinks = fragmentReferences(model.fragmentStatements ?? [], address);
  const links = [...new Map(rawLinks.map((item) => [item.href, item])).values()];
  if (!links.length) return null;
  const Disclosure = context.component<UiDisclosureProps>("ui.disclosure");
  return (
    <Disclosure appearance="plain" label={t("fragment-references")} collapsible={false}>
      <ul className="m-0 flex list-none flex-col p-0" data-region="fragment-mentions">
        {links.map((item) => (
          <MentionRow key={item.href} context={context} item={item} />
        ))}
      </ul>
    </Disclosure>
  );
}

const STATUS_LABEL_KEYS: Readonly<Record<VerificationStatus, string>> = {
  verified: "fragment-status-verified",
  grounded: "fragment-status-grounded",
  "quote-basis": "fragment-status-quote-basis",
  "needs-review": "fragment-status-needs-review",
  ungrounded: "fragment-status-ungrounded",
};

function StatusBadge({
  context,
  status,
}: {
  readonly context: UiComponentContext;
  readonly status: VerificationStatus;
}) {
  const text = t(STATUS_LABEL_KEYS[status]);
  const variant: NonNullable<UiBadgeProps["variant"]> =
    status === "verified" ? "neutral" : status === "needs-review" ? "attention" : "outline";
  if (context.hasReactComponent?.("ui.badge") === false) return <span>{text}</span>;
  const Badge = context.component<UiBadgeProps>("ui.badge");
  return (
    <Badge variant={variant} status wrap>
      {text}
    </Badge>
  );
}

function ApproveError({
  context,
  error,
}: {
  readonly context: UiComponentContext;
  readonly error?: string | undefined;
}) {
  if (!error) return null;
  if (context.hasReactComponent?.("ui.alert") === false) return <p>{error}</p>;
  const Alert = context.component<UiAlertProps>("ui.alert");
  return <Alert variant="problem">{error}</Alert>;
}

function useApproveAction(
  context: UiComponentContext,
  stmtId: string,
  version: number,
  expectedApproval: ExpectedApprovalPayload,
  onChanged?: () => void,
) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const approve = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const payload = {
        id: stmtId,
        expectedVersion: version,
        expectedApproval,
        patch: { acceptance: "accepted" },
      };
      const result = record(
        await context.invoke(
          "graph.write",
          { key: createRequestId(), writes: [{ type: "statement", action: "update", input: payload }] },
          context.signal,
        ),
      );
      if (result?.outcome === "committed") onChanged?.();
      else setError(t("fragment-approve-failed"));
    } catch (cause) {
      const msg = cause instanceof Error ? cause.message : "";
      setError(
        /interactive|forbidden|agent/i.test(msg) ? t("fragment-approve-forbidden") : t("fragment-approve-failed"),
      );
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, approve };
}

function ApproveButton({
  context,
  stmtId,
  version,
  expectedApproval,
  onChanged,
}: {
  readonly context: UiComponentContext;
  readonly stmtId: string;
  readonly version: number;
  readonly expectedApproval: ExpectedApprovalPayload;
  readonly onChanged?: (() => void) | undefined;
}) {
  const { busy, error, approve } = useApproveAction(context, stmtId, version, expectedApproval, onChanged);
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <div className="flex flex-col gap-2">
      <Button
        variant="outline"
        disabled={busy}
        onClick={() => {
          void approve();
        }}
      >
        {t("fragment-approve")}
      </Button>
      <ApproveError context={context} error={error} />
    </div>
  );
}

function canApproveStatus(
  context: UiComponentContext,
  status: VerificationStatus,
  statement?: JsonObject,
): statement is JsonObject & { readonly id: string; readonly version: number } {
  const canUpdate = context.operations.some((op) => op.name === "graph.write");
  return Boolean(
    statement &&
    canUpdate &&
    status !== "verified" &&
    status !== "ungrounded" &&
    typeof statement.id === "string" &&
    typeof statement.version === "number",
  );
}

interface ApprovableOption {
  readonly key: string;
  readonly label: string;
  readonly payload: ExpectedApprovalPayload;
}

function collectApprovableOptions(
  ownerRef: UiObjectModel["ref"],
  statement: JsonObject | undefined,
  sources: readonly FragmentSource[],
): ApprovableOption[] {
  if (!statement) return [];
  return sources.flatMap((src) => {
    if (src.resolvedKind === "quote") return [];
    const payload = buildExpectedApproval(ownerRef, statement, src);
    if (!payload) return [];
    return [{ key: `${payload.sourceId}:${payload.sourceLocator}`, label: src.label, payload }];
  });
}

function selectRadioGroup(context: UiComponentContext, count: number) {
  if (count <= 1 || context.hasReactComponent?.("ui.radio-group") === false) return undefined;
  return context.component<UiRadioGroupProps>("ui.radio-group");
}

function ApprovalControl({
  context,
  status,
  statement,
  options,
  onChanged,
}: {
  readonly context: UiComponentContext;
  readonly status: VerificationStatus;
  readonly statement?: JsonObject | undefined;
  readonly options: readonly ApprovableOption[];
  readonly onChanged?: (() => void) | undefined;
}) {
  const [selectedKey, setSelectedKey] = useState<string>(options[0]?.key ?? "");
  const active = options.find((opt) => opt.key === selectedKey) ?? options[0];
  if (!active || !canApproveStatus(context, status, statement)) return null;
  const RadioGroup = selectRadioGroup(context, options.length);
  return (
    <div className="flex flex-col items-start gap-2" data-region="fragment-actions">
      {RadioGroup ? (
        <RadioGroup
          aria-label={t("fragment-approve-source")}
          value={active.key}
          onValueChange={setSelectedKey}
          options={options.map((opt) => ({ value: opt.key, label: opt.label }))}
        />
      ) : null}
      <ApproveButton
        context={context}
        stmtId={statement.id}
        version={statement.version}
        expectedApproval={active.payload}
        onChanged={onChanged}
      />
    </div>
  );
}

function FragmentText({
  context,
  text,
  label = t("fragment-text"),
}: {
  readonly context: UiComponentContext;
  readonly text?: string | undefined;
  readonly label?: string;
}) {
  if (!text) return null;
  const Disclosure = context.component<UiDisclosureProps>("ui.disclosure");
  return (
    <Disclosure appearance="plain" label={label} collapsible={false}>
      <p className="m-0 text-small text-ink">{text}</p>
    </Disclosure>
  );
}

const inspectorHeading = (address: FragmentAddress) =>
  address.step && address.order ? t("step-inspector", { order: String(address.order) }) : t("fragment-evidence-title");

type FragmentInspectorProps = {
  readonly context: UiComponentContext;
  readonly model: UiObjectModel;
  readonly address: FragmentAddress;
  readonly onBack: () => void;
  readonly onChanged?: (() => void) | undefined;
};

function useMobileInspectorFocus(address: FragmentAddress) {
  const backButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!window.matchMedia("(width < 741px)").matches) return;
    backButton.current?.focus({ preventScroll: true });
    backButton.current?.scrollIntoView({ block: "start" });
  }, [address]);
  return backButton;
}

function matchingFileRelation(model: UiObjectModel, filePath: string, candidateId?: string) {
  return model.relations.find(
    (r) =>
      r.direction === "out" && (r.label === filePath || (candidateId !== undefined && r.target.id === candidateId)),
  );
}

function fileEvidenceSource(model: UiObjectModel, ev: JsonObject): FragmentSource | undefined {
  const label = formatEvidencePath(ev);
  if (!label || typeof ev.path !== "string") return undefined;
  const candidateId = optionalStr(ev.fileId) ?? optionalStr(ev.sourceId);
  const rel = matchingFileRelation(model, ev.path, candidateId);
  return {
    label,
    resolvedKind: "file",
    ...(rel
      ? { targetId: rel.target.id, href: targetHref({ kind: "object", ref: rel.target }) }
      : candidateId
        ? { targetId: candidateId }
        : {}),
    filePath: ev.path,
  };
}

function propertyEvidenceSource(model: UiObjectModel): FragmentSource | undefined {
  const ev = jsonObject(model.evidence ?? model.properties.evidence);
  if (!ev) return undefined;
  const externalUrl = safeHttpUrl(ev.url);
  return externalUrl
    ? { label: externalUrl, resolvedKind: "external", url: externalUrl }
    : fileEvidenceSource(model, ev);
}

function resolveEffectiveAddress(rows: readonly JsonObject[], address: FragmentAddress): FragmentAddress | undefined {
  if (matchingStatements(rows, address).length > 0) return address;
  const fieldAddr: FragmentAddress = { field: address.field, fragmentId: address.field };
  if (address.fragmentId !== address.field && matchingStatements(rows, fieldAddr).length > 0) return fieldAddr;
  if (rows.some((row) => matches(row, undefined))) return undefined;
  return address;
}

function inspectorState(model: UiObjectModel, address: FragmentAddress) {
  const rows = model.fragmentStatements ?? [];
  const effectiveAddr = resolveEffectiveAddress(rows, address);
  const statementSources = fragmentSources(rows, effectiveAddr);
  const fallbackSource = statementSources.length === 0 ? propertyEvidenceSource(model) : undefined;
  const sources = fallbackSource ? [fallbackSource] : statementSources;
  const { status, statement } = effectiveAddr
    ? verificationStatus(rows, model.ref, effectiveAddr, statementSources)
    : { status: (statementSources.length ? "grounded" : "ungrounded") as VerificationStatus, statement: undefined };
  const approvableOptions = collectApprovableOptions(model.ref, statement, statementSources);
  return { sources, status, statement, approvableOptions };
}

export function FragmentInspector({
  context,
  model,
  address,
  onBack,
  onChanged,
}: FragmentInspectorProps): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const Header = context.component<UiPageHeaderProps>("ui.page-header");
  const backButton = useMobileInspectorFocus(address);
  const { sources, status, statement, approvableOptions } = inspectorState(model, address);
  const statementText = optionalStr(statement?.text);
  return (
    <section data-region="fragment-inspector" className="flex flex-col gap-3">
      <Button ref={backButton} variant="ghost" onClick={onBack}>
        ← {t("all-card-relations")}
      </Button>
      <Header variant="section" title={inspectorHeading(address)} />
      <div className="flex flex-col items-start gap-2" data-verification-status={status}>
        <StatusBadge context={context} status={status} />
      </div>
      <FragmentText context={context} text={address.text === statementText ? undefined : address.text} />
      <FragmentEvidence context={context} sources={sources} collapsible={false} />
      <FragmentText context={context} text={statementText} label={t("fragment-statement-text")} />
      <ApprovalControl
        context={context}
        status={status}
        statement={statement}
        options={approvableOptions}
        onChanged={onChanged}
      />
      <FragmentReferences context={context} model={model} address={address} />
    </section>
  );
}
