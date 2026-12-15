/** Source citations and the source template read the graph's pinned file text, never the raw HTTP source endpoint. */
import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { uuid } from 'zod';
import { decodeCitation, type Citation } from '../../../../src/page-contract/citation.js';
import { Button } from './ui/button.js';
import { Alert, AlertDescription } from './ui/alert.js';
import { Badge } from './ui/badge.js';
import { Card, CardHeader, CardContent } from './ui/card.js';
import { Disclosure, DisclosureSummary } from './ui/disclosure.js';
import { FileCard, FileCardBody, FileCardHeader } from './ui/file-card.js';
import { FileSource } from './ui/drawing.js';
import { SyntaxToken } from './ui/syntax-token.js';
import { TechnicalText } from './ui/technical-text.js';
import { InlineGroup, Metadata, Paragraph, SectionTitle, TextLink } from './ui/typography.js';
import { entityAddress, retainedSourceAddress, sourceAddress } from '../address.js';
import { postQuery } from '../client.js';
import { grammarOf, highlightLines, plainLines, type HighlightedLine } from './file-highlight.js';
import { at } from './format.js';
import { follow } from './relations.js';
import type { SectionContext } from './types.js';

interface SourceText {
  readonly text: string;
  readonly blob: string;
  readonly moved?: boolean;
  readonly fileId?: string | null;
  readonly fileKind?: string | null;
  readonly language: string | null;
  readonly lines: number;
  readonly binary: boolean;
  readonly from: number;
  readonly complete: boolean;
  readonly next: { readonly line: number; readonly column: number } | null;
}
const QUERY = `query Citation($repository: String!, $path: String!, $from: Int, $to: Int, $blob: String, $fromColumn: Int) {
  source(repository: $repository, path: $path, from: $from, to: $to, blob: $blob, fromColumn: $fromColumn) {
    text blob moved language lines binary from complete fileId fileKind next { line column }
  }
}`;
const PINNED_QUERY = `query RetainedCitation($repository: String!, $path: String!, $from: Int, $to: Int, $blob: String, $fromColumn: Int, $evidenceTarget: ID!) {
  source(repository: $repository, path: $path, from: $from, to: $to, blob: $blob, fromColumn: $fromColumn, evidenceTarget: $evidenceTarget) {
    text blob moved language lines binary from complete fileId fileKind next { line column }
  }
}`;
const evidenceId = uuid();

function useSource(base: string, repository: unknown, path: unknown, from: number, to?: number, snapshot?: string) {
  const [answer, setAnswer] = useState<SourceText | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [lines, setLines] = useState<readonly HighlightedLine[]>([]);
  const [busy, setBusy] = useState(false);
  const [moved, setMoved] = useState(false);
  const current = useRef<SourceText | null>(null);
  const generation = useRef(0);
  const loading = useRef(false);
  const load = useCallback(async (next: boolean): Promise<void> => {
    if (typeof repository !== 'string' || typeof path !== 'string' || loading.current) return;
    const previous = next ? current.current : null;
    if (next && previous?.next == null) return;
    const version = generation.current;
    loading.current = true;
    setBusy(true); setFailure(null);
    try {
      const held = await postQuery<{ readonly source: SourceText | null }>(base, snapshot === undefined ? QUERY : PINNED_QUERY, {
        repository, path, from: previous?.next?.line ?? from,
        ...(to === undefined ? {} : { to }),
        ...(previous === null ? {} : { blob: previous.blob, fromColumn: previous.next?.column }),
        ...(snapshot === undefined ? {} : { evidenceTarget: snapshot }),
      });
      if (version !== generation.current) return;
      if (held.errors.length > 0) throw new Error(held.errors.map((error) => error.message).join('; '));
      if (held.data?.source == null) { setFailure('unavailable'); return; }
      const source = held.data.source;
      const changed = source.moved === true || (previous !== null && source.blob !== previous.blob);
      if (snapshot !== undefined && changed) { setFailure('unavailable'); return; }
      const combined = {
        ...source,
        ...(previous === null || changed ? {} : { from: previous.from, text: previous.text + source.text }),
      };
      current.current = combined;
      setAnswer(combined); setMoved(changed);
      setLines(plainLines(combined.text));
      const highlighted = await highlightLines(combined.text, grammarOf(source.language ?? undefined, path));
      if (version === generation.current) setLines(highlighted);
    } catch (error) { if (version === generation.current) setFailure(error instanceof Error ? error.message : String(error)); }
    finally { if (version === generation.current) { loading.current = false; setBusy(false); } }
  }, [base, repository, path, from, to, snapshot]);
  useEffect(() => {
    generation.current += 1; loading.current = false; current.current = null;
    setAnswer(null); setFailure(null); setLines([]); setMoved(false);
    void load(false);
    return () => { generation.current += 1; };
  }, [load]);
  return { answer, failure, lines, busy, moved, more: () => load(true) };
}

function sourceLine(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 2_147_483_647;
}

function pinnedCitation(evidence: unknown, trail: unknown, kind: unknown): { repository: string; path: string; lineStart: number; lineEnd: number; snapshot: string } | undefined {
  const snapshot = at(evidence, 'targetUid');
  const path = at(evidence, 'locator.path');
  const lineStart = at(evidence, 'locator.lineStart');
  const lineEnd = at(evidence, 'locator.lineEnd');
  if (typeof snapshot !== 'string' || !evidenceId.safeParse(snapshot).success
    || typeof path !== 'string' || path === '' || !sourceLine(lineStart) || !sourceLine(lineEnd) || lineEnd < lineStart
    || !Array.isArray(trail) || typeof kind !== 'string') return undefined;
  const repositories = trail.filter(one => at(one, 'kind') === kind);
  const repository = at(repositories[0], 'label');
  if (repositories.length !== 1 || typeof repository !== 'string' || repository === '') return undefined;
  return { repository, path, lineStart, lineEnd, snapshot };
}

function PinnedSourceLink({ context, evidence, trail, repositoryKind }: {
  readonly context: SectionContext;
  readonly evidence: unknown;
  readonly trail: unknown;
  readonly repositoryKind: unknown;
}): ReactElement {
  const { t } = useTranslation();
  const path = at(evidence, 'locator.path');
  const line = at(evidence, 'locator.lineStart');
  const label = typeof path === 'string' && sourceLine(line) ? `${path}:${line}` : t('knowledge.source.missing');
  const place = pinnedCitation(evidence, trail, repositoryKind);
  if (place === undefined) return <Metadata>{label}</Metadata>;
  const href = context.base + retainedSourceAddress(place.repository, place.path, place.lineStart, place.lineEnd, place.snapshot);
  return <TextLink href={href} {...follow(context.open, href)}>{label}</TextLink>;
}

export function AssertionSourceLink({ assertions, ...props }: Omit<Parameters<typeof PinnedSourceLink>[0], 'evidence'> & { readonly assertions: unknown }): ReactElement {
  return <PinnedSourceLink {...props} evidence={selectedEvidence(assertions)} />;
}

export function SourceSection({ context }: { readonly context: SectionContext }): ReactElement {
  const { t } = useTranslation();
  const evidencePath = context.section.params['evidencePath'];
  const assertionsPath = context.section.params['assertionsPath'];
  if (typeof evidencePath === 'string' || typeof assertionsPath === 'string') {
    const evidence = typeof assertionsPath === 'string'
      ? selectedEvidence(at(context.data, assertionsPath))
      : at(context.data, evidencePath);
    const place = pinnedCitation(evidence, at(context.data, context.section.params['repositoryPath']), context.section.params['repositoryKind']);
    if (place === undefined) return <Metadata>{t('knowledge.source.missing')}</Metadata>;
    if (context.section.params['openExcerpt'] === true) {
      return <CitationExcerpt context={context} evidence={evidence} place={place} snapshot={place.snapshot} />;
    }
    const identity = JSON.stringify([context.base, place.repository, place.path, place.snapshot, place.lineStart, place.lineEnd]);
    return <RetainedCitation key={identity} context={context} evidence={evidence} place={place} />;
  }
  const evidence = at(context.data, context.section.params['path']);
  const place = evidence == null ? null : decodeCitation(evidence, 'wiki/app/src/components/source.tsx');
  return <CitationExcerpt context={context} evidence={evidence} place={place} />;
}

/** The single evidence item of the selected assertion, if the graph has an unambiguous citation. */
export function selectedEvidence(assertions: unknown): unknown {
  const claims = Array.isArray(assertions) ? assertions.filter(assertion => at(assertion, 'selected') === true) : [];
  const sources = at(claims[0], 'evidence');
  return claims.length === 1 && Array.isArray(sources) && sources.length === 1 ? sources[0] : undefined;
}

export function RetainedSourceLink({ context, evidence, trail, repositoryKind }: {
  readonly context: SectionContext; readonly evidence: unknown; readonly trail: unknown; readonly repositoryKind: string;
}): ReactElement | null {
  const path = at(evidence, 'locator.path');
  const line = at(evidence, 'locator.lineStart');
  if (typeof path !== 'string' || path === '' || !sourceLine(line)) return null;
  const label = `${path}:${line}`;
  const place = pinnedCitation(evidence, trail, repositoryKind);
  if (place === undefined || place.lineEnd === null || place.lineStart === null || place.repository === null || place.path === null) return <Metadata>{label}</Metadata>;
  const href = context.base + retainedSourceAddress(place.repository, place.path, place.lineStart, place.lineEnd, place.snapshot);
  return <TextLink href={href} onClick={event => {
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    context.open(href);
  }}>{label}</TextLink>;
}

/** Resolve a projected link's source repository when its inline excerpt is opened. */
export function RelationSource({ context, evidence, entityId, repositoryKind }: {
  readonly context: SectionContext; readonly evidence: unknown; readonly entityId: string; readonly repositoryKind: string;
}): ReactElement {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return <Disclosure onToggle={event => { setOpen(event.currentTarget.open); }}>
    <DisclosureSummary>{t('knowledge.source.open')}</DisclosureSummary>
    {open ? <RelationSourceExcerpt context={context} evidence={evidence} entityId={entityId} repositoryKind={repositoryKind} /> : null}
  </Disclosure>;
}

function RelationSourceExcerpt({ context, evidence, entityId, repositoryKind }: {
  readonly context: SectionContext; readonly evidence: unknown; readonly entityId: string; readonly repositoryKind: string;
}): ReactElement {
  const { t } = useTranslation();
  const [result, setResult] = useState<{ trail: unknown; failure?: string }>();
  useEffect(() => {
    const controller = new AbortController();
    void postQuery<{ entity: { trail: unknown } | null }>(context.base,
      'query EvidenceRepository($id: ID!) { entity(id: $id) { trail { kind label } } }',
      { id: entityId }, controller.signal).then(answer => {
      if (controller.signal.aborted) return;
      if (answer.errors.length > 0) throw new Error(answer.errors.map(error => error.message).join(', '));
      setResult({ trail: answer.data?.entity?.trail });
    }).catch((failure: unknown) => {
      if (!controller.signal.aborted) setResult({ trail: undefined, failure: String(failure) });
    });
    return () => controller.abort();
  }, [context.base, entityId]);
  if (result === undefined) return <Metadata>{t('knowledge.source.loading')}</Metadata>;
  if (result.failure !== undefined) return <Paragraph role="alert">{t('knowledge.source.failed', { message: result.failure })}</Paragraph>;
  const place = pinnedCitation(evidence, result.trail, repositoryKind);
  if (place === undefined) return <Metadata>{t('knowledge.source.missing')}</Metadata>;
  return <CitationExcerpt context={context} evidence={evidence} place={place} snapshot={place.snapshot} />;
}

function RetainedCitation({ context, evidence, place }: {
  readonly context: SectionContext; readonly evidence: unknown; readonly place: Citation & { readonly snapshot: string };
}): ReactElement {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return <Disclosure onToggle={event => { setOpen(event.currentTarget.open); }}>
    <DisclosureSummary>{t('knowledge.source.open')}</DisclosureSummary>
    {open ? <CitationExcerpt context={context} evidence={evidence} place={place} snapshot={place.snapshot} /> : null}
  </Disclosure>;
}

function CitationExcerpt({ context, evidence, place, snapshot }: {
  readonly context: SectionContext; readonly evidence: unknown; readonly place: Citation | null; readonly snapshot?: string;
}): ReactElement {
  const { t } = useTranslation();
  const repository = place?.repository;
  const path = place?.path;
  const start = place?.lineStart ?? 1;
  const end = place?.lineEnd ?? undefined;
  const { answer, failure, lines, busy, more } = useSource(context.base, repository, path, start, end, snapshot);
  if (typeof path !== 'string' || typeof repository !== 'string') return <Metadata>{t('knowledge.source.missing')}</Metadata>;
  const address = snapshot !== undefined && end !== undefined ? retainedSourceAddress(repository, path, start, end, snapshot)
    : answer?.fileId == null || answer.fileKind == null ? sourceAddress(repository, path, start)
      : `${entityAddress(answer.fileKind, answer.fileId)}#L${String(start)}`;
  const href = context.base + address;
  const location = `${repository}: ${path}:${String(start)}${end === undefined || end === start ? '' : `-${String(end)}`}`;
  let web: URL | null = null;
  const url = at(evidence, context.section.params['urlPath']);
  if (typeof url === 'string') {
    try { const candidate = new URL(url); if (candidate.protocol === 'https:' || candidate.protocol === 'http:') web = candidate; } catch { /* An invalid graph URL is not a link. */ }
  }
  const shown = answer === null || answer.text === '' ? 0 : plainLines(answer.text).length;
  const total = end === undefined ? answer?.lines ?? 0 : end - start + 1;
  return <Card data-testid="source-card">
    <CardHeader><InlineGroup flush>
      <TextLink href={href}>{location}</TextLink>
      {answer?.language == null ? null : <Badge>{answer.language}</Badge>}
      {web === null ? null : <TextLink href={web.href} target="_blank" rel="noreferrer noopener">{t('knowledge.source.openOnHost', { host: web.hostname })}</TextLink>}
    </InlineGroup></CardHeader>
    <CardContent>
      {failure !== null ? <Alert variant="problem"><AlertDescription>{failure === 'unavailable' ? t(snapshot === undefined ? 'knowledge.source.unavailable' : 'knowledge.source.retainedUnavailable') : t('knowledge.source.failed', { message: failure })}</AlertDescription></Alert>
        : answer === null ? <Metadata role="status">{t('knowledge.source.loading')}</Metadata>
        : answer.binary ? <Metadata>{t('knowledge.source.binary')}</Metadata>
        : answer.text === '' ? <Metadata>{t('knowledge.fileText.empty')}</Metadata>
        : <TechnicalText surface data-testid="source-excerpt">{lines.map((line, index) => <SyntaxToken key={index} colors={{}} fontStyle={0}>{`${String(answer.from + index)}  `}{line.map((token, at) => <SyntaxToken key={at} colors={token.color === undefined ? {} : { color: token.color }} fontStyle={token.fontStyle ?? 0}>{token.content}</SyntaxToken>)}{'\n'}</SyntaxToken>)}</TechnicalText>}
      {answer !== null && !answer.binary && (shown < total || answer.next !== null) ? <Paragraph data-testid="source-cut">
        {t('knowledge.source.cut', { shown, total })}{' '}
        {snapshot === undefined ? <TextLink href={href}>{t('knowledge.source.open')}</TextLink>
          : answer.next === null ? null : <Button disabled={busy} disabledReason={t('knowledge.source.loading')} onClick={() => void more()}>{t('knowledge.source.more')}</Button>}
      </Paragraph> : null}
    </CardContent>
  </Card>;
}

/** The file's own name, the way a reader says which file is open: the last segment of the path it was read from. */
function fileNameOf(path: string): string {
  const parts = path.split('/').filter(part => part !== '');
  return parts.at(-1) ?? path;
}

/** The dedicated source address is composed from this template section, not a separate legacy page. */
export function SourcePageSection({ context }: { readonly context: SectionContext }): ReactElement {
  const { t } = useTranslation();
  const repository = context.variables[String(context.section.params['repoVariable'])];
  const path = context.variables[String(context.section.params['pathVariable'])];
  const evidenceVariable = context.section.params['evidenceVariable'];
  const pinned = typeof evidenceVariable === 'string';
  const evidence = pinned ? context.variables[evidenceVariable] : undefined;
  const line = context.variables[String(context.section.params['lineVariable'])];
  const end = context.variables[String(context.section.params['endVariable'])];
  const valid = pinned && typeof evidence === 'string' && evidenceId.safeParse(evidence).success
    && sourceLine(line) && sourceLine(end) && end >= line;
  const { answer, failure, lines, busy, moved, more } = useSource(
    context.base, repository, !pinned || valid ? path : undefined, valid ? line : 1, valid ? end : undefined, valid ? evidence : undefined,
  );
  const box = useRef<HTMLDivElement | null>(null);
  const scrolledTo = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!sourceLine(line) || answer === null || failure !== null || line > answer.lines) return;
    const target = `${repository}:${path}:${line}`;
    if (scrolledTo.current === target) return;
    const row = box.current?.querySelector(`#L${line}`);
    if (row !== null && row !== undefined) {
      scrolledTo.current = target;
      row.scrollIntoView({ block: 'center' });
    } else if (!pinned && !busy && answer.next !== null) {
      void more();
    }
  }, [answer, busy, failure, line, lines.length, more, path, pinned, repository]);
  if (typeof repository !== 'string' || typeof path !== 'string') return <Metadata>{t('knowledge.source.missing')}</Metadata>;
  if ((pinned && !valid) || failure === 'unavailable') return <Paragraph role="alert">{t(pinned ? 'knowledge.source.retainedUnavailable' : 'knowledge.source.unavailable')}</Paragraph>;
  if (failure !== null) return <Paragraph role="alert">{t('knowledge.source.failed', { message: failure })}</Paragraph>;
  if (answer === null) return <Metadata role="status">{t('knowledge.source.loading')}</Metadata>;
  // A retained source is a citation opened as a page: the reader must see which file it is and be able to walk to the whole
  // of it from here (ALX-3114). The path is the link, and «Открыть полный файл» is the same walk stated as a press; both
  // open at the first cited line.
  const fullLine = typeof line === 'number' && Number.isInteger(line) && line >= 1 ? line : answer.from;
  const fullHref = context.base + (answer.fileId == null || answer.fileKind == null
    ? sourceAddress(repository, path, fullLine)
    : `${entityAddress(answer.fileKind, answer.fileId)}#L${String(fullLine)}`);
  return <FileCard data-testid="source-page">
    <FileCardHeader>
      <SectionTitle data-testid="source-file-name">{fileNameOf(path)}</SectionTitle>
      <InlineGroup flush>
        {pinned ? <Badge>{t('knowledge.source.retained')}</Badge> : null}
        <Badge>{repository}</Badge>
        {answer.language === null ? null : <Badge>{answer.language}</Badge>}
        <Metadata>{t('knowledge.source.count', { count: answer.lines })}</Metadata>
      </InlineGroup>
    </FileCardHeader>
    <FileCardBody source>
      <InlineGroup flush>
        {pinned
          ? <TextLink data-testid="source-path" href={fullHref} {...follow(context.open, fullHref)}>{path}</TextLink>
          : <Metadata>{path}</Metadata>}
        {pinned
          ? <TextLink data-testid="source-open-full" href={fullHref} {...follow(context.open, fullHref)}>{t('knowledge.source.openFull')}</TextLink>
          : null}
      </InlineGroup>
      {moved ? <Metadata>{t('knowledge.source.moved')}</Metadata> : null}
      {answer.binary ? <Paragraph>{t('knowledge.source.binary')}</Paragraph>
        : answer.text === '' ? <Paragraph>{t('knowledge.fileText.empty')}</Paragraph>
        : <FileSource ref={box} lines={lines} startLine={answer.from} wrap />}
      {answer.next === null ? null : (
        <InlineGroup flush>
          <Metadata>{t('knowledge.fileText.cut', { line: answer.next.line, column: answer.next.column })}</Metadata>
          <Button size="sm" variant="outline" disabled={busy} disabledReason={t('knowledge.source.loading')} onClick={() => void more()}>{t('knowledge.source.more')}</Button>
          {busy ? <Metadata role="status">{t('knowledge.source.loading')}</Metadata> : null}
        </InlineGroup>
      )}
    </FileCardBody>
  </FileCard>;
}
