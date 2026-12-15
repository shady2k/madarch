/**
 * One entity's relations (decision 0036, section 3 and 7): the rows the graph answered, grouped by the relation they were
 * read through, each group naming the relation in the direction it was read («Содержится в», «Изменён коммитами») and
 * saying how many rows it holds. A commit is drawn as a short hash, its message, its date and its author; everything
 * else as the label of the entity at the other end, linked to its page.
 */
import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { titleIn } from '../../../../src/page-contract/index.js';
import { useRef, useState } from 'react';
import { LinkChip } from './ui/metadata-line.js';
import { Button } from './ui/button.js';
import { PaginationBar, PaginationSummary } from './ui/filter-bar.js';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/table.js';
import { Provenance, provenanceParts } from './provenance.js';
import { formatValue } from './format.js';
import { InlineGroup, Metadata, PageSection, Paragraph, SectionTitle, TextLink } from './ui/typography.js';
import { at, localized } from './format.js';
import { CommitLine, isCommit, type CommitNode } from './commit.js';
import { entityHref, edgesOf, nextOf, qualifiedLabel, rowKey, rowKeys, totalOf } from './connection.js';
import type { OpenPage } from '../address.js';
import type { SectionContext } from './types.js';

interface RelationRow {
  readonly relation?: unknown;
  readonly label?: unknown;
  readonly edge?: unknown;
  readonly inverse?: unknown;
  readonly node?: unknown;
}

interface RelationGroup {
  readonly key: string;
  readonly word: string;
  /** A connection's rows as the graph answered them: `{node}` for a connection, the row itself for a list. */
  readonly rows: readonly Record<string, unknown>[];
  /** How many rows the relation holds, when the answer states a count beside its page. */
  readonly total?: number;
}

export function RelationsSection({ context }: { readonly context: SectionContext }): ReactElement {
  const { t } = useTranslation();
  const [page, setPage] = useState(0);
  const cursors = useRef<(string | undefined)[]>([undefined]);
  const sources = context.section.params['sources'];
  const connection = at(context.data, context.section.params['path']);
  const labelPath = typeof context.section.params['labelPath'] === 'string' ? context.section.params['labelPath'] : 'relation';
  // A section that asks one relation of its own (`related`) names the edge it read; a backlinks section reads them all.
  const named = typeof context.section.params['edge'] === 'string' ? String(context.section.params['edge']) : undefined;
  // A section that pages through its connection pages through the graph's edges: its rows are those edges, and the
  // pager's count is their count (ALX-2621, finding 4). Collapsing two edges into one row reads the whole answer, so it
  // is done only when the section holds the whole answer.
  const paged = (context.section.query ?? '').includes(`$${context.section.id}_after`);
  const next = nextOf(connection);
  const groups = named === undefined
    ? groupOf(edgesOf(connection), paged)
    : [{
        key: `${named}\u0000${context.section.params['inverse'] === true ? 'in' : 'out'}`,
        // The words come from the published catalogue through the answer's `relationLabel`; a section that names an
        // edge and receives no words shows none, never the edge's key (owner's decision, 2026-11-15).
        word: String((connection as Record<string, unknown> | undefined)?.['relationLabel'] ?? ''),
        rows: rowsOf(edgesOf(connection), paged && (page > 0 || next.hasNext)),
        total: totalOf(connection) || edgesOf(connection).length,
      }];
  if (Array.isArray(sources)) return <DirectedRelations context={context} sources={sources as { path: string; direction: string }[]} />;
  // A relation with no rows is no relation: a zero count over nothing is not drawn as a group (madarch-64o5.83).
  const drawn = groups.filter((group) => group.rows.length > 0);
  if (drawn.length === 0) {
    return <Paragraph data-testid="relations-empty">{localized(context.section.params['emptyText'], context.language) ?? titleIn(context.section.title, context.language) ?? t('knowledge.linksHere')}</Paragraph>;
  }
  const compact = context.section.params['layout'] === 'chips' && !next.hasNext && page === 0
    && drawn.reduce((count, group) => count + Math.max(group.total ?? 0, group.rows.length), 0) <= 12;
  const hasNamedSection = named !== undefined && titleIn(context.section.title, context.language) !== undefined;
  return (
    <>
      {drawn.map((group) => {
        const keys = rowKeys(group.rows, relationKey);
        return (
          <PageSection unstyled key={group.key} data-testid="relation-group" data-relation={group.key}>
            {compact && hasNamedSection ? null : <SectionTitle>{`${group.word} · ${String(group.total ?? group.rows.length)}`}</SectionTitle>}
            {/* A list of one column needs no header row: an empty cell over every relation says nothing (ALX-2610, flow C). */}
            {compact ? <InlineGroup flush data-testid="relation-chips">
              {group.rows.map((row, index) => <RelationLink key={keys[index]} row={row} labelPath={labelPath} context={context} chip />)}
            </InlineGroup> : <Table>
              <TableBody>
                {group.rows.map((row, at2) => (
                  <TableRow key={keys[at2]}><TableCell>{<RelationLink row={row} labelPath={labelPath} context={context} />}</TableCell></TableRow>
                ))}
              </TableBody>
            </Table>}
          </PageSection>
        );
      })}
      {/* A pager is drawn only when a page stands before or after this one: a lone page needs no bar (ALX-2610, flow C). */}
      {paged && (next.hasNext || page > 0) ? (
        <PaginationBar>
          <PaginationSummary>{`${String(page + 1)} · ${new Intl.NumberFormat(context.language).format(totalOf(connection))}`}</PaginationSummary>
          <Button size="icon-sm" aria-label={t('knowledge.previousPage')} disabled={page === 0 || context.busy} disabledReason={context.busy ? t('common.loading') : t('common.firstPage')} onClick={() => {
            const previous = cursors.current[page - 1];
            context.reload({ [`${context.section.id}_after`]: previous ?? null });
            setPage(page - 1);
          }}>{t('common.previousSymbol')}</Button>
          <Button size="icon-sm" aria-label={t('knowledge.nextPage')} disabled={!next.hasNext || context.busy} disabledReason={context.busy ? t('common.loading') : t('common.lastPage')} onClick={() => {
            cursors.current = [...cursors.current.slice(0, page + 1), next.cursor];
            context.reload({ [`${context.section.id}_after`]: next.cursor ?? null });
            setPage(page + 1);
          }}>{t('common.nextSymbol')}</Button>
        </PaginationBar>
      ) : null}
    </>
  );
}

function DirectedRelations({ context, sources }: { readonly context: SectionContext; readonly sources: readonly { path: string; direction: string; after?: string }[] }): ReactElement {
  const { t } = useTranslation();
  const [pages, setPages] = useState<Record<string, number>>({});
  const cursors = useRef<Record<string, (string | null)[]>>({});
  const params = context.section.params;
  const columns = (Array.isArray(params['columns']) ? params['columns'] : []) as { label: unknown; path: string }[];
  const directions = ['outgoing', 'incoming', 'self'];
  // A source page the graph cut is said, not hidden: a page marked `hasNextPage` or a whole count larger than the rows
  // read is both a cut, and the number is named only when the graph stated it (ALX-3037).
  const cut = sources.flatMap(source => {
    const connection = at(context.data, source.path);
    const shown = edgesOf(connection).length;
    const total = totalOf(connection);
    if (!nextOf(connection).hasNext && total <= shown) return [];
    return [{ shown, ...(total > shown ? { total } : {}) }];
  });
  const cutSentence = cut.map(part => part.total === undefined
    ? t('knowledge.relationsMoreUnstated', { shown: part.shown })
    : t('knowledge.tableMoreRelations', { shown: part.shown, total: part.total })).join(' · ');
  const rows = directions.flatMap(direction => sources.filter(source => source.direction === direction).flatMap(source => edgesOf(at(context.data, source.path)).map(row => ({ direction, row }))));
  const keys = rowKeys(rows, ({ direction, row }) => JSON.stringify([direction, relationKey(row)]));
  // A page that read nothing but was cut still says so: hiding it would hide the cut with it.
  const canReturn = sources.some(source => (pages[source.path] ?? 0) > 0);
  if (rows.length === 0 && cut.length === 0 && !canReturn && params['omitEmpty'] === true) return <></>;
  if (rows.length === 0 && !canReturn) return <>
    <Paragraph data-testid="relations-empty">{localized(params['emptyText'], context.language) ?? t('knowledge.linksHere')}</Paragraph>
    {cut.length === 0 ? null : <Paragraph data-testid="relations-cut">{cutSentence}</Paragraph>}
  </>;
  const ru = context.language.startsWith('ru');
  const labels: Record<string, string> = ru ? { outgoing: 'Исходящий ↗', incoming: 'Входящий ↙', self: 'На себя ↺' } : { outgoing: 'Outgoing ↗', incoming: 'Incoming ↙', self: 'Self ↺' };
  const unspecified = localized(params['unspecified'], context.language) ?? '—';
  if (params['layout'] === 'list') return <>
    {rows.map(({ direction, row }, index) => <Paragraph key={keys[index]}>
      <Metadata>{labels[direction]} · </Metadata><RelationLink row={row} labelPath="label" context={context} />
    </Paragraph>)}
    {sources.map(source => {
      if (source.after === undefined) return null;
      const connection = at(context.data, source.path);
      const next = nextOf(connection);
      const page = pages[source.path] ?? 0;
      if (!next.hasNext && page === 0) return null;
      const variable = source.after;
      return <PaginationBar key={source.path}>
        <PaginationSummary>{`${labels[source.direction]} · ${String(page + 1)} · ${new Intl.NumberFormat(context.language).format(totalOf(connection))}`}</PaginationSummary>
        <Button size="icon-sm" aria-label={`${labels[source.direction]} ${t('knowledge.previousPage')}`} disabled={page === 0 || context.busy} disabledReason={context.busy ? t('common.loading') : t('common.firstPage')} onClick={() => {
          context.reload({ [variable]: cursors.current[source.path]?.[page - 1] ?? null });
          setPages(current => ({ ...current, [source.path]: page - 1 }));
        }}>{t('common.previousSymbol')}</Button>
        <Button size="icon-sm" aria-label={`${labels[source.direction]} ${t('knowledge.nextPage')}`} disabled={!next.hasNext || context.busy} disabledReason={context.busy ? t('common.loading') : t('common.lastPage')} onClick={() => {
          cursors.current[source.path] = [...(cursors.current[source.path] ?? [null]).slice(0, page + 1), next.cursor ?? null];
          context.reload({ [variable]: next.cursor ?? null });
          setPages(current => ({ ...current, [source.path]: page + 1 }));
        }}>{t('common.nextSymbol')}</Button>
      </PaginationBar>;
    })}
    {sources.some(source => source.after === undefined) && cut.length > 0 ? <Paragraph data-testid="relations-cut">{cutSentence}</Paragraph> : null}
  </>;
  return <><Table data-testid="directed-relations"><TableHeader><TableRow>
    {params['showDirection'] === true ? <TableHead>{ru ? 'Направление' : 'Direction'}</TableHead> : null}
    {columns.map((column, index) => <TableHead key={index}>{localized(column.label, context.language) ?? ''}</TableHead>)}
    {typeof params['sourcePath'] === 'string' ? <TableHead>{ru ? 'Источник' : 'Source'}</TableHead> : null}
  </TableRow></TableHeader><TableBody>{rows.map(({ direction, row }, index) => <TableRow key={keys[index]}>
    {params['showDirection'] === true ? <TableCell>{labels[direction]}</TableCell> : null}
    {columns.map((column, columnIndex) => <TableCell key={columnIndex}>{formatValue(at(row, column.path), 'text', context.language) || unspecified}</TableCell>)}
    {typeof params['sourcePath'] === 'string' ? <TableCell>{(() => {
      // The same contract as a section's `provenancePath` (madarch-47vw.39): the value the template names is read as
      // readable provenance, so an address is drawn only when the graph states one, and never invented here.
      const parts = provenanceParts(at(row, params['sourcePath']), context.base, t);
      return parts.length > 0 ? <Provenance parts={parts} context={context} /> : unspecified;
    })()}</TableCell> : null}
  </TableRow>)}</TableBody></Table>
  {cut.length === 0 ? null : <Paragraph data-testid="relations-cut">{cutSentence}</Paragraph>}
  </>;
}

function relationKey(row: Record<string, unknown>): string {
  const node = (row['node'] ?? row) as Record<string, unknown>;
  const other = (node['from'] ?? node['to'] ?? node) as Record<string, unknown>;
  return JSON.stringify([node['edge'] ?? node['relation'], node['id'] ?? row['cursor'], rowKey(other)]);
}

/** One row per entity: a relation may repeat between the same ends (two imports on two lines), and a reader sees the file once. */
function uniqueRows(rows: readonly Record<string, unknown>[]): Record<string, unknown>[] {
  const seen = new Set<string>();
  return rows.filter((row) => {
    const held = (row['node'] ?? {}) as Record<string, unknown>;
    const node = (held['from'] ?? held['to'] ?? held) as Record<string, unknown>;
    const id = typeof (node as Record<string, unknown>)['id'] === 'string' ? String((node as Record<string, unknown>)['id']) : JSON.stringify(node);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

/**
 * A group's rows: one per entity when the section holds the whole answer, one per edge when it is one page of a paged
 * answer. A page of edges cannot be collapsed by entity without lying about its count — two pages would carry the same
 * link while the pager counted edges (ALX-2621, finding 4).
 */
function rowsOf(rows: readonly Record<string, unknown>[], paged: boolean): Record<string, unknown>[] {
  return paged ? [...rows] : uniqueRows(rows);
}

/**
 * The rows of one connection, grouped by what they mean to the reader: a relation's words in the direction it was read,
 * the fullest group first. Two edges that a kind's catalogue spells the same way in the same direction are one group, so
 * the same entity is linked once under one heading (ALX-2610, flow C); the words, not the edge's key, are the heading.
 * A relation the catalogue gave no words is grouped by its own key in that direction, never merged with another
 * relation that happens to word nothing too (ALX-2621, finding 4).
 */
function groupOf(rows: readonly Record<string, unknown>[], paged: boolean): RelationGroup[] {
  const groups = new Map<string, { key: string; word: string; rows: Record<string, unknown>[] }>();
  for (const outer of rows) {
    // A connection's row is `{node}`; the relation's own fields stand on that node, or on the row itself for a list.
    const row = (outer['node'] ?? outer) as RelationRow;
    // A heading is a relation's words as the published catalogue declares them (owner's decision, 2026-11-15): the
    // answer carries them, and the app holds no vocabulary and guesses none from the key.
    const word = typeof row.label === 'string' ? row.label : '';
    const direction = row.inverse === true ? 'in' : 'out';
    const relation = typeof row.relation === 'string' ? row.relation : typeof row.edge === 'string' ? row.edge : '';
    const key = `${word === '' ? relation : word}\u0000${direction}`;
    const held = groups.get(key) ?? { key, word, rows: [] };
    held.rows.push(outer);
    groups.set(key, held);
  }
  // One entity is one row, and one link: two edges that reach the same entity under one heading say it once.
  return [...groups.values()]
    .map((group) => ({ ...group, rows: rowsOf(group.rows, paged) }))
    .sort((left, right) => right.rows.length - left.rows.length || (left.word < right.word ? -1 : 1));
}

/** The entity at the other end of one row, linked, or the commit's own line when the row is one. */
function RelationLink({ row, labelPath, context, chip = false }: { row: RelationRow; labelPath: string; context: SectionContext; chip?: boolean }): ReactElement {
  const node = (row.node ?? row) as Record<string, unknown>;
  // A `related` section's row is the entity itself; a backlinks row names its other end (`from`/`to`).
  const other = (node['from'] ?? node['to'] ?? node) as Record<string, unknown>;
  if (!chip && isCommit(other)) {
    return <CommitLine commit={other as CommitNode} base={context.base} open={context.open} language={context.language} />;
  }
  const href = entityHref(other);
  const label = (context.section.params['qualifyByTrail'] === true ? qualifiedLabel(other) : String(other['label'] ?? '')) || (href ?? '');
  const relationWord = localized(node[labelPath], context.language);
  const Link = chip ? LinkChip : TextLink;
  return href === undefined
    ? <Metadata>{relationWord ?? label}</Metadata>
    : <Link href={context.base + href} title={label} {...follow(context.open, context.base + href)}>{label}</Link>;
}

/**
 * A press on a link walks to the page it names: in the tab in front, or, under a control or command press, in a tab of
 * its own. A shift or alt press is the browser's own (a window of its own), and so is the middle button at `onAuxClick`.
 */
export function follow(open: OpenPage, address: string): {
  readonly onClick: (event: { button: number; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; preventDefault: () => void }) => void;
  readonly onAuxClick: (event: { button: number; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; preventDefault: () => void }) => void;
} {
  const go = (event: { button: number; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; preventDefault: () => void }): void => {
    if (event.button !== 0 || event.shiftKey || event.altKey) return;
    event.preventDefault();
    open(address, { newTab: event.ctrlKey || event.metaKey });
  };
  return { onClick: go, onAuxClick: (event) => { if (event.button === 1) go(event); } };
}
