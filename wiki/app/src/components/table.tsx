/**
 * A connection as a table (decision 0036, section 7): the columns the template names, the page it asked for, and the
 * presses the page acts on — the next page and the previous one through `$<sectionId>_after`, and the filter and the
 * sort through `$<sectionId>_where` and `$<sectionId>_orderBy` when the section's query declares them. A column no row
 * holds a value for is not drawn, so a template that asks fields some of its records lack reads as the records' own
 * shape.
 */
import { Fragment, useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Badge } from './ui/badge.js';
import { InlineGroup } from './ui/typography.js';
import { Button } from './ui/button.js';
import { FilterBar, FilterField, PaginationBar, PaginationSummary } from './ui/filter-bar.js';
import { Input } from './ui/input.js';

import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/table.js';
import { Paragraph, TextLink } from './ui/typography.js';
import { at, dateOf, formatValue, hostOf, localized } from './format.js';
import { CommitLine, isCommit, type CommitNode } from './commit.js';
import { edgesOf, entityHref, nextOf, qualifiedLabel, totalOf } from './connection.js';
import { follow } from './relations.js';
import { AssertionSourceLink, RetainedSourceLink, selectedEvidence } from './source.js';
import { isFieldFormat } from '../../../../src/page-contract/schema.js';
import { postQuery } from '../client.js';
import type { SectionContext } from './types.js';

interface Column {
  readonly label?: unknown;
  readonly path?: unknown;
  readonly format?: unknown;
  readonly sortField?: unknown;
  readonly hideIfAllEmpty?: boolean;
  readonly entityPath?: unknown;
  readonly sourceRepository?: { readonly trailPath: string; readonly kind: string };
  readonly distinctLinks?: boolean;
  readonly qualifyByTrail?: boolean;
  readonly trailKind?: string;
  readonly sourceRepositoryKind?: string;
  /** The words a value-set cell reads as, by the token the field holds. */
  readonly values?: Readonly<Record<string, unknown>>;
  readonly parts?: readonly { readonly path: string; readonly label: unknown; readonly values?: Readonly<Record<string, unknown>> }[];
  readonly badges?: readonly { readonly path: string; readonly label: unknown; readonly when?: 'true' | 'present' }[];
  /**
   * The cell is the amount of a nested list rather than one value: the field added up in each of its rows. The list's
   * declared whole count (`completePath`) is compared with the rows read, so a list the page cut draws no smaller total.
   */
  readonly total?: { readonly of?: unknown; readonly completePath?: unknown };
  /** The words a cell shows when it holds nothing, so a column the graph states no field for still says so. */
  readonly unspecified?: unknown;
}

/** The amount a column totals over one row's nested list, or undefined when that list was cut (madarch-47vw.23). */
function columnTotal(column: Column, row: Readonly<Record<string, unknown>>): number | undefined {
  const of = column.total?.of;
  const completePath = column.total?.completePath;
  if (typeof of !== 'string' || typeof completePath !== 'string') return undefined;
  const held = edgesOf(at(row, column.path));
  const whole = at(row, completePath);
  if (whole !== held.length) return undefined;
  let sum = 0;
  for (const edge of held) {
    const value = at(edge, of);
    if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
    sum += value;
  }
  return Number.isFinite(sum) ? sum : undefined;
}

function columnValue(column: Column, row: Readonly<Record<string, unknown>>): unknown {
  return column.total === undefined ? at(row, column.path) : columnTotal(column, row);
}
function isNumeric(column: Column): boolean {
  return column.format === 'number' || column.format === 'percent' || column.format === 'bytes';
}
function badgeLabels(column: Column, row: Readonly<Record<string, unknown>>, language: string): string[] {
  const candidates = column.badges ?? (typeof column.path === 'string' ? [{ path: column.path, label: column.label }] : []);
  return candidates.flatMap(flag => {
    const label = localized(flag.label, language);
    const value = at(row, flag.path);
    return label !== undefined && (flag.when === 'present' ? hasValue(value) : value === true) ? [label] : [];
  });
}
function hasValue(value: unknown): boolean {
  return value != null && value !== '' && (!Array.isArray(value) || value.length > 0);
}

interface FilterFieldDecl {
  readonly label?: unknown;
  readonly field?: unknown;
  readonly operator?: unknown;
}

/** One facet a template declares: the field its counts group by, and the path its groups arrive at. */
interface FacetDecl {
  readonly label?: unknown;
  readonly field?: unknown;
  readonly path?: unknown;
}

/**
 * The where a search text asks for (madarch-64o5.128): the field's contains, merged into the filters the reader already
 * chose, and removed again when the text is cleared.
 */
export function searchWhere(where: Readonly<Record<string, unknown>>, field: string, text: string): Record<string, unknown> {
  const next = { ...where };
  if (text === '') delete next[field];
  else next[field] = { _contains: text };
  return next;
}

/**
 * The address of the entity a row names. A `related` connection answers the entity itself, while a generated relation
 * answers the edge, with the entity under it — both name the page the row opens, so a pressed row goes to the entity and
 * never to nothing (madarch-47vw.19).
 */
function hrefOf(row: Record<string, unknown>): string | undefined {
  const node = (row['node'] ?? row) as Record<string, unknown>;
  const held = entityHref(node);
  if (held !== undefined) return held;
  const inner = node['node'];
  return typeof inner === 'object' && inner !== null ? entityHref(inner as Record<string, unknown>) : undefined;
}

/** The columns a template lets a reader sort by. */
function sortableOf(columns: readonly Column[]): readonly Column[] {
  return columns.filter((column) => typeof column.sortField === 'string');
}

/** Whether the section's query reads one of the paging variables the page supplies. */
function reads(section: SectionContext['section'], name: string): boolean {
  return (section.query ?? '').includes(`$${name}`);
}

interface RowSource {
  readonly path: string;
  readonly key: string;
  readonly fields: Readonly<Record<string, string>>;
}

/** Map a relation's rows to the table's fields and retain its entity links, including when the primary list is absent. */
function rowsFromSource(data: unknown, source: RowSource | undefined) {
  const connection = source === undefined ? undefined : at(data, source.path);
  const rows: Record<string, unknown>[] = [];
  const links = new Map<unknown, string>();
  if (source !== undefined) for (const entry of edgesOf(connection)) {
    const row = Object.fromEntries(Object.entries(source.fields).map(([field, path]) => [field, at(entry, path)]));
    rows.push(row);
    const key = row[source.key];
    const href = hrefOf(entry);
    if (key != null && href !== undefined) links.set(key, href);
  }
  return { connection, rows, links };
}

export function TableSection({ context }: { readonly context: SectionContext }): ReactElement {
  const { t } = useTranslation();
  const { section, data, language } = context;
  const [cursors, setCursors] = useState<(string | undefined)[]>([undefined]);
  const [page, setPage] = useState(0);
  const connection = at(data, section.params['path']);
  const rowSource = section.params['rowSource'] as RowSource | undefined;
  const source = rowsFromSource(data, rowSource);
  const total = totalOf(connection ?? source.connection);
  const rows = connection == null ? source.rows : edgesOf(connection);
  const next = nextOf(connection ?? source.connection);
  const declared = (Array.isArray(section.params['columns']) ? section.params['columns'] : []) as Column[];
  const [qualified, setQualified] = useState<Record<string, string>>({});
  // The rows each visited page held: a template may ask `first: 20` while the component's own default is 50, so the
  // summary counts what the connection answered rather than what a parameter guessed.
  const [sizes, setSizes] = useState<number[]>([]);
  const targetIds = [...new Set(declared.filter(column => column.qualifyByTrail === true).flatMap(column => rows.flatMap(row => edgesOf(columnValue(column, row)).flatMap(edge => {
    const node = (edge['node'] ?? edge) as Record<string, unknown>;
    const target = (node['node'] ?? node) as Record<string, unknown>;
    return typeof target['id'] === 'string' ? [target['id']] : [];
  }))))].sort();
  const qualificationKey = JSON.stringify(targetIds);
  useEffect(() => {
    const ids = JSON.parse(qualificationKey) as string[];
    if (ids.length === 0) { setQualified({}); return; }
    const controller = new AbortController();
    setQualified({});
    const chunks = Array.from({ length: Math.ceil(ids.length / 50) }, (_, i) => ids.slice(i * 50, (i + 1) * 50));
    void Promise.all(chunks.map(chunk => {
      const definitions = chunk.map((_, i) => `$id${i}: ID!`).join(', ');
      const fields = chunk.map((_, i) => `e${i}: entity(id: $id${i}) { id label trail { label } }`).join(' ');
      const variables = Object.fromEntries(chunk.map((id, i) => [`id${i}`, id]));
      return postQuery<Record<string, Record<string, unknown> | null>>(context.base, `query Qualified(${definitions}) { ${fields} }`, variables, controller.signal);
    })).then(answers => {
      if (controller.signal.aborted || answers.some(answer => answer.errors.length > 0)) return;
      setQualified(Object.fromEntries(answers.flatMap(answer => Object.values(answer.data ?? {}).flatMap(entity => entity && typeof entity['id'] === 'string' ? [[entity['id'], qualifiedLabel(entity)]] : []))));
    });
    return () => { controller.abort(); };
  }, [context.base, qualificationKey]);
  // A column every row leaves empty is not this list's shape: the template asks the fields its records may hold.
  const columns = rows.length === 0 ? declared : declared.filter(column => {
    if (column.hideIfAllEmpty === false) return true;
    if (column.hideIfAllEmpty !== true && (column.unspecified !== undefined || column.total !== undefined || column.format === 'badges')) return true;
    // A cell may hold more than its own value: the words it joins and the entity it names are read too, so a column
    // whose CHECK stands while its type is empty stays (ALX-3037).
    return rows.some(row => column.format === 'badges'
      ? badgeLabels(column, row, language).length > 0
      : (column.format === 'links' || column.format === 'chips' ? edgesOf(columnValue(column, row)).length > 0 || nextOf(columnValue(column, row)).hasNext || totalOf(columnValue(column, row)) > 0 : hasValue(columnValue(column, row)))
        || (column.parts ?? []).some(part => hasValue(at(row, part.path)))
        || (column.entityPath !== undefined && hasValue(at(row, column.entityPath))));
  });
  const filters = (Array.isArray(section.params['filterFields']) ? section.params['filterFields'] : []) as FilterFieldDecl[];
  const facets = (Array.isArray(section.params['facets']) ? section.params['facets'] : []) as FacetDecl[];
  const searchLabel = typeof section.params['searchField'] === 'string' ? t('knowledge.tableSearch')
    : localized(filters[0]?.label, language) ?? t('knowledge.tableSearch');
  const searchField = typeof section.params['searchField'] === 'string' ? section.params['searchField'] : (filters[0] === undefined ? '' : String(filters[0].field ?? ''));
  // The where the page holds: one entry per filter (the search text and each facet's chosen value), merged so a search
  // and a facet narrow each other (madarch-64o5.128).
  const [where, setWhere] = useState<Record<string, unknown>>({});
  const [filterText, setFilterText] = useState('');
  const [sortField, setSortField] = useState('');
  const [sortDirection, setSortDirection] = useState<'ASC' | 'DESC'>('ASC');
  // The search asks the server once the reader stops typing, so one word costs one query, not one per letter; the
  // first draw asks nothing, since the page already holds the unfiltered rows.
  const lastAsked = useRef('');
  useEffect(() => {
    if (!canFilter || searchField === '' || filterText === lastAsked.current) return;
    const timer = setTimeout(() => { lastAsked.current = filterText; askText(filterText); }, 300);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterText]);
  const canPage = reads(section, `${section.id}_after`);
  const canFilter = (filters.length > 0 || facets.length > 0) && reads(section, `${section.id}_where`);
  const canSort = sortableOf(columns).length > 0 && reads(section, `${section.id}_orderBy`);
  // Keep the header and its filter visible when the filter returns no rows.
  const headerSearch = canFilter && searchField !== '' && section.params['searchInHeader'] === true;

  // A press asks the server for another page; the page the reader sees turns only when that answer's rows arrive, so the
  // summary never mixes the asked page's offset with the rows on screen (ALX-3114: 57 rows once read `51–60 / 57`). The
  // rows of one answer are counted for the page they answer, which is why the turn and the count happen together.
  const askedPage = useRef<number | null>(null);
  const seenConnection = useRef<unknown>(connection);
  useEffect(() => {
    const arrived = seenConnection.current !== connection;
    seenConnection.current = connection;
    const asked = askedPage.current;
    // A page the reader asked for turns with its own rows; any other answer (a filter, a sort, a reload in place) counts
    // for the page on screen.
    const answerOf = arrived && asked !== null ? asked : page;
    askedPage.current = null;
    setSizes((held) => {
      if (held[answerOf] === rows.length) return held;
      const next = [...held];
      next[answerOf] = rows.length;
      return next;
    });
    if (arrived && asked !== null) setPage(asked);
  }, [connection]);
  const askPage = (cursor: string | undefined, at2: number): void => {
    const variables: Record<string, unknown> = {};
    if (canPage) variables[`${section.id}_after`] = cursor ?? null;
    askedPage.current = at2;
    context.reload(variables);
    setCursors((held) => (at2 === 0 ? [undefined] : [...held.slice(0, at2), cursor]));
  };
  /** Asks the server for one where, as one page of the same section: the total and the rows are the server's. */
  const askWhere = (next: Record<string, unknown>): void => {
    if (!canFilter) return;
    setWhere(next);
    context.reload({ [`${section.id}_where`]: Object.keys(next).length === 0 ? null : next });
    setPage(0);
    setCursors([undefined]);
  };
  const askText = (text: string): void => {
    if (!canFilter || searchField === '') return;
    askWhere(searchWhere(where, searchField, text));
  };
  const askSort = (field: string): void => {
    if (!canSort) return;
    const direction = field === sortField && sortDirection === 'ASC' ? 'DESC' : 'ASC';
    setSortField(field);
    setSortDirection(direction);
    context.reload({ [`${section.id}_orderBy`]: field === '' ? null : [{ field, direction }] });
    setPage(0);
    setCursors([undefined]);
  };

  const body: ReactNode[][] = rows.map((row) => {
    const href = hrefOf(row) ?? (rowSource === undefined ? undefined : source.links.get(row[rowSource.key]));
    return columns.map((column, index) => {
      const value = columnValue(column, row);
      if (column.format === 'source-link' && column.sourceRepository !== undefined) {
        return <AssertionSourceLink context={context} assertions={value} trail={at(data, column.sourceRepository.trailPath)} repositoryKind={column.sourceRepository.kind} />;
      }
      if (column.format === 'badges') {
        const labels = badgeLabels(column, row, language);
        return labels.length === 0 ? '—' : <InlineGroup flush>{labels.map((label, at) => <Badge key={at}>{label}</Badge>)}</InlineGroup>;
      }
      if (column.trailKind !== undefined) {
        const entity = Array.isArray(value) ? value.find(one => at(one, 'kind') === column.trailKind) : undefined;
        const address = typeof entity === 'object' && entity !== null ? entityHref(entity) : undefined;
        const href = address === undefined ? undefined : context.base + address;
        return href === undefined ? '—' : <TextLink href={href} {...follow(context.open, href)}>{String(at(entity, 'label') ?? '')}</TextLink>;
      }
      if (column.format === 'source' && column.sourceRepositoryKind !== undefined) {
        return <RetainedSourceLink context={context} evidence={selectedEvidence(value)} trail={at(row['node'] ?? row, 'trail')} repositoryKind={column.sourceRepositoryKind} />;
      }
      const format = isFieldFormat(column.format) ? column.format : 'text';
      if (format === 'commit' && isCommit(value)) {
        return <CommitLine commit={value as CommitNode} base={context.base} open={context.open} language={language} withDate={false} withAuthor={false} />;
      }
      if (format === 'links' || column.format === 'chips') {
        const edges = edgesOf(value);
        const seen = new Set<string>();
        const linked = edges.flatMap(edge => {
          const node = (edge['node'] ?? edge) as Record<string, unknown>;
          const target = (node['node'] ?? node) as Record<string, unknown>;
          const address = entityHref(target);
          if (column.distinctLinks === true && address !== undefined) {
            if (seen.has(address)) return [];
            seen.add(address);
          }
          return [target];
        });
        const more = nextOf(value);
        return <>
          {linked.map((target, at2) => {
            const address = entityHref(target);
            const label = column.qualifyByTrail === true ? (typeof target['id'] === 'string' ? qualified[target['id']] : undefined) ?? qualifiedLabel(target) : String(target['label'] ?? '');
            const link = <TextLink href={address === undefined ? undefined : context.base + address} {...(address === undefined ? {} : follow(context.open, context.base + address))}>{label}{column.format !== 'chips' && at2 + 1 < linked.length ? ', ' : ''}</TextLink>;
            // A chip is its own element; a plain list stays one run of links with its commas, so an index's columns
            // never break into separate lines (ALX-3037).
            return column.format === 'chips' ? <Badge key={at2}>{link}</Badge> : <Fragment key={at2}>{link}</Fragment>;
          })}
          {more.hasNext ? <Paragraph>{t('knowledge.tableMoreRelations', { shown: edges.length, total: totalOf(value) })}</Paragraph> : null}
        </>;
      }
      if (format === 'repository') {
        const url = typeof value === 'string' ? value : '';
        return url === '' ? t('knowledge.productRepository') : hostOf(url);
      }
      // A text column that names the row itself reads as the entity's qualified name: a column listed by its own
      // label alone is ambiguous once several tables hold a column of that name (ALX-3061).
      const subject = (column.entityPath === undefined ? row['node'] ?? row : at(row, column.entityPath)) as unknown;
      const named = column.qualifyByTrail === true && format === 'text' && typeof subject === 'object' && subject !== null
        && value === (subject as Record<string, unknown>)['label'];
      // A value-set field holds a token; the template states the words that token reads as, and a token it states none
      // for stays as the graph wrote it (madarch-47vw.23's rule for the values a row names).
      const stated = typeof value === 'string' && column.values !== undefined && Object.hasOwn(column.values, value)
        ? (localized(column.values[value], language) ?? '') : undefined;
      const held = stated ?? (named
        ? qualifiedLabel(subject as Record<string, unknown>)
        : format === 'date'
          ? (dateOf(value, language) ?? '')
          : Array.isArray(value) ? value.map((one) => formatValue(one, format, language)).join(', ') : formatValue(value, format, language));
      const parts = (column.parts ?? []).flatMap(part => {
        const partValue = at(row, part.path);
        if (!hasValue(partValue)) return [];
        const mapped = localized(part.values?.[String(partValue)], language);
        const text = mapped ?? formatValue(partValue, 'text', language);
        const prefix = localized(part.label, language) ?? '';
        return text === '' ? [] : [prefix === '' ? text : `${prefix} ${text}`];
      });
      const written = [held === '' ? (localized(column.unspecified, language) ?? '') : held, ...parts].filter(Boolean).join(' · ');
      // The first column of a row that is an entity reads as the link to it: a list is where a reader goes next.
      const entity = at(row, column.entityPath);
      const target = column.entityPath === undefined ? (index === 0 ? href : undefined) : typeof entity === 'object' && entity !== null ? hrefOf({ node: entity }) : undefined;
      const label = target !== undefined
        ? <TextLink href={context.base + target} {...follow(context.open, context.base + target)}>{written}</TextLink>
        : written;
      const flags = column.badges === undefined ? [] : badgeLabels(column, row, language);
      return flags.length === 0 ? label : <InlineGroup flush>{label}{flags.map((flag, at) => <Badge key={at}>{flag}</Badge>)}</InlineGroup>;
    });
  });
  const before = sizes.slice(0, page).reduce((sum, size) => sum + (size ?? 0), 0);
  // The range on screen is bounded by what the graph says the list holds, whatever a page's own rows suggest (ALX-3114).
  const upTo = total > before ? Math.min(before + rows.length, total) : before + rows.length;
  // The connection's own paging state decides: a page before this one or a next page makes a pager.
  const paged = canPage && (page > 0 || next.hasNext);
  const searchInput = <Input value={filterText} type="search" aria-label={searchLabel} placeholder={searchLabel} onChange={(event) => { setFilterText(event.target.value); }} onKeyDown={(event) => { if (event.key === 'Enter') askText(filterText); }} data-testid="table-search" />;

  return (
    <>
      {headerSearch ? <FilterBar><FilterField>{searchInput}</FilterField></FilterBar> : null}
      {canFilter && section.params['searchInHeader'] !== true ? (
        <FilterBar>
          {searchField === '' ? null : (
            <FilterField>
              {localized(filters[0]?.label, language) ?? t('knowledge.tableSearch')}
              {searchInput}
            </FilterField>
          )}
          {searchField === '' ? null : (
            <Button variant="default" size="sm" onClick={() => askText(filterText)} data-testid="table-find">{t('knowledge.tableFind')}</Button>
          )}
          {Object.keys(where).length === 0 ? null : <Button variant="default" size="sm" onClick={() => { setFilterText(''); askWhere({}); }} data-testid="table-clear">{t('knowledge.tableClear')}</Button>}

        </FilterBar>
      ) : null}
      {facets.map((facet, index) => {
        const field = typeof facet.field === 'string' ? facet.field : '';
        const groups = at(data, facet.path) as readonly { readonly key?: unknown; readonly count?: unknown }[] | undefined;
        if (field === '' || groups === undefined) return null;
        const active = where[field] as { _eq?: unknown } | undefined;
        return (
          <FilterBar key={String(index)} data-testid={`table-facet-${field}`}>
            <FilterField>{localized(facet.label, language) ?? field}</FilterField>
            {groups.map((group, at2) => {
              const value = group.key;
              // A group whose key the answer omits is not a pressed filter: with no filter active, nothing was chosen by the
              // reader (`undefined === undefined` would otherwise read as chosen).
              const pressed = active !== undefined && active._eq === value;
              // A group whose value the graph does not hold names what it is instead of printing nothing before the count
              // (ALX-3404): «(1 380)» under «Язык» said no more than the number. `formatValue` keeps returning nothing for
              // an absent value, so the label stands where that nothing would — the shape `bars.tsx` already uses.
              const named = formatValue(value, 'text', language) || t('knowledge.tableFacetEmpty');
              return (
                <Button key={String(at2)} variant={pressed ? 'default' : 'ghost'} size="sm" aria-pressed={pressed} data-testid={`table-facet-${field}-${String(value)}`} onClick={() => {
                  const next = { ...where };
                  if (pressed) delete next[field];
                  else next[field] = { _eq: value };
                  askWhere(next);
                }}>{`${named} (${new Intl.NumberFormat(language).format(Number(group.count ?? 0))})`}</Button>
              );
            })}
          </FilterBar>
        );
      })}
      {rows.length > 0 || headerSearch ? (
        <Table data-testid="table" stickyHeader={section.params['stickyHeader'] === true}>
          <TableHeader>
            <TableRow>{columns.map((column, index) => {
              const field = typeof column.sortField === 'string' ? column.sortField : '';
              const label = localized(column.label, language) ?? '';
              return (
                <TableHead key={String(index)} numeric={isNumeric(column)} aria-sort={canSort && field !== '' && field === sortField ? (sortDirection === 'ASC' ? 'ascending' : 'descending') : undefined}>
                  {canSort && field !== '' ? <Button variant="ghost" size="sm" onClick={() => askSort(field)} data-testid={`table-sort-${field}`}>{label}</Button> : label}
                </TableHead>
              );
            })}</TableRow>
          </TableHeader>
          <TableBody>
            {body.map((cells, index) => {
              const anchor = at(rows[index], section.params['rowAnchorPath']);
              const id = typeof anchor === 'string' ? `${String(section.params['rowAnchorPrefix'] ?? '')}${anchor}` : undefined;
              return <TableRow key={String(index)} id={id}>{cells.map((cell, at2) => <TableCell key={String(at2)} numeric={isNumeric(columns[at2]!)}>{cell}</TableCell>)}</TableRow>;
            })}
          </TableBody>
        </Table>
      ) : null}
      {rows.length === 0 ? <Paragraph data-testid="table-empty">{localized(section.params['emptyText'], language) ?? t('knowledge.tableEmpty')}</Paragraph> : null}
      {rows.length === 0 || !paged ? null : (
        <PaginationBar>
          <PaginationSummary data-testid="pagination-summary">{`${String(before + 1)}–${String(upTo)} / ${new Intl.NumberFormat(language).format(total)}`}</PaginationSummary>
          {canPage ? (
            <>
              <Button size="icon-sm" aria-label={t('knowledge.previousPage')} disabled={page === 0 || context.busy} disabledReason={context.busy ? t('common.loading') : t('common.firstPage')} onClick={() => { askPage(cursors[page - 1], page - 1); }}>{t('common.previousSymbol')}</Button>
              <Button size="icon-sm" aria-label={t('knowledge.nextPage')} disabled={!next.hasNext || context.busy} disabledReason={context.busy ? t('common.loading') : t('common.lastPage')} onClick={() => { askPage(next.cursor, page + 1); }}>{t('common.nextSymbol')}</Button>
            </>
          ) : null}
        </PaginationBar>
      )}
    </>
  );
}
