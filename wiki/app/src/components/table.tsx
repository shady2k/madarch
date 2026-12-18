/**
 * A connection as a table (decision 0036, section 7): the columns the template names, the page it asked for, and the
 * presses the page acts on — the next page and the previous one through `$<sectionId>_after`, and the filter and the
 * sort through `$<sectionId>_where` and `$<sectionId>_orderBy` when the section's query declares them. A column no row
 * holds a value for is not drawn, so a template that asks fields some of its records lack reads as the records' own
 * shape.
 */
import { Fragment, useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { PlusIcon } from 'lucide-react';
import { Badge } from './ui/badge.js';
import { InlineGroup } from './ui/typography.js';
import { Button } from './ui/button.js';
import { ChoiceMenu } from './ui/choice-menu.js';
import { FilterBar, FilterCount, FilterField, FilterSearchInput, PaginationBar, PaginationSummary } from './ui/filter-bar.js';
import { Input } from './ui/input.js';
import { useRecordActions } from './ui/page-actions.js';
import { Table, TableBody, TableCell, TableClampedText, TableCodeLink, TableCodeText, TableDateText, TableEmptyState, TableHead, TableHeader, TableMutedDash, TablePrimaryLink, TableRow, TableSortButton } from './ui/table.js';
import { Metadata, Paragraph, TextLink } from './ui/typography.js';
import { at, dateOf, formatValue, hostOf, localized } from './format.js';
import { CommitLine, isCommit, type CommitNode } from './commit.js';
import { edgesOf, entityHref, nextOf, qualifiedLabel, rowKey, rowKeys, totalOf } from './connection.js';
import { follow } from './relations.js';
import { AssertionSourceLink, RetainedSourceLink, selectedEvidence } from './source.js';
import { isFieldFormat } from '../../../../src/page-contract/schema.js';
import { prepareAddress } from '../address.js';
import { postQuery } from '../client.js';
import type { SectionContext } from './types.js';

interface EvidenceEntryView {
  readonly targetUid?: string;
  readonly target?: Readonly<Record<string, unknown>> | null;
  readonly relation?: string;
  readonly locator?: unknown;
  readonly historicalValidity?: string;
  readonly currentApplicability?: string;
  readonly availability?: string;
}

interface DetailAssertionView {
  readonly id?: string;
  readonly selected?: boolean;
  readonly value?: unknown;
  readonly evidence?: readonly EvidenceEntryView[];
}

interface DetailEntry {
  readonly name: string;
  readonly label?: string | null;
  readonly type: string;
  readonly key?: boolean;
  readonly contested?: boolean;
  readonly value?: unknown;
  readonly assertions?: readonly DetailAssertionView[];
}

interface StatusWorkflowView {
  readonly field: string;
  readonly statuses: readonly string[];
  readonly satisfies: readonly string[] | null;
}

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
  readonly detailField?: string;
  readonly detailFields?: readonly string[];
  readonly codeLink?: boolean;
  readonly primaryTitle?: boolean;
  readonly autoKind?: 'badge' | 'date' | 'clamped' | 'number';
}

const CODE_KEY_PRIORITY = ['identifier', 'key', 'code', 'slug', 'number', 'id'];
const BADGE_FIELDS = new Set(['status', 'priority']);
const BODY_FIELDS = new Set(['content', 'body', 'markdown', 'raw', 'ddl', 'source', 'excerpt']);

function encodeFacetValue(value: unknown): string {
  if (value === null) return '__null__';
  if (value === undefined) return '__undefined__';
  return `v:${String(value)}`;
}
const ACTIVE_STATUS_TOKENS = new Set(['in_progress', 'active', 'in_review']);

const COMMON_VALUE_TOKENS: Readonly<Record<string, Readonly<{ en: string; ru: string }>>> = {
  open: { en: 'Open', ru: 'Открыта' },
  in_progress: { en: 'In progress', ru: 'В работе' },
  blocked: { en: 'Blocked', ru: 'Заблокирована' },
  closed: { en: 'Closed', ru: 'Закрыта' },
  done: { en: 'Done', ru: 'Выполнена' },
  archived: { en: 'Archived', ru: 'В архиве' },
  deferred: { en: 'Deferred', ru: 'Отложена' },
  tombstone: { en: 'Tombstone', ru: 'Архивная метка' },
  p0: { en: 'Critical', ru: 'Критический' },
  p1: { en: 'High', ru: 'Высокий' },
  p2: { en: 'Normal', ru: 'Обычный' },
  p3: { en: 'Low', ru: 'Низкий' },
  p4: { en: 'Backlog', ru: 'Когда-нибудь' },
};

function detailsOfRow(row: Readonly<Record<string, unknown>>): readonly DetailEntry[] {
  const node = (row['node'] ?? row) as Record<string, unknown>;
  return Array.isArray(node['details']) ? node['details'] as DetailEntry[] : [];
}

function detailOf(row: Readonly<Record<string, unknown>>, fieldName: string): DetailEntry | undefined {
  return detailsOfRow(row).find((entry) => entry.name === fieldName);
}

function humanizeFieldName(name: string, language: string): string {
  const words = name.replaceAll('_', ' ').replaceAll('-', ' ');
  return words.charAt(0).toLocaleUpperCase(language) + words.slice(1);
}

function isDateDetail(entry: DetailEntry): boolean {
  return entry.type === 'timestamp' || entry.type === 'date' || entry.type === 'datetime';
}

function deriveAutoColumns(declared: readonly Column[], rows: readonly Record<string, unknown>[], language: string): readonly Column[] {
  if (rows.length === 0) return declared;
  const fieldMeta = new Map<string, { entry: DetailEntry; label: string; nonEmpty: boolean; equalsLabelCount: number; nonEmptyCount: number; order: number }>();
  let order = 0;
  for (const row of rows) {
    const node = (row['node'] ?? row) as Record<string, unknown>;
    const nodeLabel = typeof node['label'] === 'string' ? node['label'] : '';
    for (const entry of detailsOfRow(row)) {
      let meta = fieldMeta.get(entry.name);
      if (meta === undefined) {
        const label = typeof entry.label === 'string' && entry.label !== '' ? entry.label : humanizeFieldName(entry.name, language);
        meta = { entry, label, nonEmpty: false, equalsLabelCount: 0, nonEmptyCount: 0, order: order++ };
        fieldMeta.set(entry.name, meta);
      } else if ((typeof entry.label === 'string' && entry.label !== '') && meta.label === humanizeFieldName(entry.name, language)) {
        meta.label = entry.label;
      }
      if (hasValue(entry.value)) {
        meta.nonEmpty = true;
        meta.nonEmptyCount += 1;
        if (String(entry.value) === nodeLabel) meta.equalsLabelCount += 1;
      }
    }
  }
  if (fieldMeta.size === 0) return declared;

  const primaryDeclared = declared[0] ?? { label: { en: 'Label', ru: 'Название' }, path: 'node.label', sortField: 'label' };
  const primaryColumn: Column = { ...primaryDeclared, primaryTitle: true };

  // 1. Key column: mono code link when a key field differs from the display label on at least one row.
  const keyFields = [...fieldMeta.values()].filter((m) => m.entry.key === true && m.entry.type !== 'json' && m.nonEmpty);
  let chosenKey: typeof keyFields[number] | undefined;
  for (const preferred of CODE_KEY_PRIORITY) {
    chosenKey = keyFields.find((m) => m.entry.name === preferred);
    if (chosenKey !== undefined) break;
  }
  if (chosenKey === undefined && keyFields.length > 0) {
    chosenKey = keyFields[keyFields.length - 1];
  }
  const showKeyColumn = chosenKey !== undefined && chosenKey.equalsLabelCount < chosenKey.nonEmptyCount;
  const codeColumn: Column | undefined = showKeyColumn && chosenKey !== undefined ? {
    label: chosenKey.label,
    detailField: chosenKey.entry.name,
    codeLink: true,
    hideIfAllEmpty: true,
  } : undefined;

  // 2. Up to two key detail fields: status/priority badges, dates tabular, short text line-clamped.
  const excluded = new Set<string>();
  if (chosenKey !== undefined) excluded.add(chosenKey.entry.name);
  if (chosenKey?.entry.name === 'key') excluded.add('tracker');
  for (const meta of fieldMeta.values()) {
    if (meta.nonEmptyCount > 0 && meta.equalsLabelCount === meta.nonEmptyCount) excluded.add(meta.entry.name);
  }

  const candidates = [...fieldMeta.values()]
    .filter((m) => !excluded.has(m.entry.name) && !BODY_FIELDS.has(m.entry.name) && m.nonEmpty && m.entry.type !== 'json' && m.entry.type !== 'value-set-value-list')
    .map((m) => {
      const name = m.entry.name;
      if (BADGE_FIELDS.has(name) || m.entry.type === 'value-set-value') {
        const tie = name === 'status' ? 0 : name === 'priority' ? 1 : 2;
        return { meta: m, rank: 0, tie, autoKind: 'badge' as const };
      }
      if (isDateDetail(m.entry)) {
        return { meta: m, rank: 1, tie: m.order, autoKind: 'date' as const };
      }
      if (m.entry.type === 'text') {
        return { meta: m, rank: 2, tie: m.order, autoKind: 'clamped' as const };
      }
      if (m.entry.type === 'integer' || m.entry.type === 'number' || m.entry.type === 'bigint') {
        return { meta: m, rank: 3, tie: m.order, autoKind: 'number' as const };
      }
      return { meta: m, rank: 4, tie: m.order, autoKind: 'clamped' as const };
    })
    .sort((a, b) => a.rank - b.rank || a.tie - b.tie || a.meta.order - b.meta.order)
    .slice(0, 2);

  const detailColumns: Column[] = candidates.map(({ meta, autoKind }) => ({
    label: meta.label,
    detailField: meta.entry.name,
    autoKind,
    format: autoKind === 'date' ? 'date' : autoKind === 'number' ? 'number' : 'text',
    hideIfAllEmpty: true,
  }));

  return [...(codeColumn === undefined ? [] : [codeColumn]), primaryColumn, ...detailColumns];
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

function statusWorkflowOfRow(row: Readonly<Record<string, unknown>>, context: SectionContext): StatusWorkflowView | null {
  const node = (row['node'] ?? row) as Record<string, unknown>;
  const inline = node['statusWorkflow'];
  if (inline !== null && typeof inline === 'object' && typeof (inline as StatusWorkflowView).field === 'string') {
    return inline as StatusWorkflowView;
  }
  const kind = typeof node['kind'] === 'string' ? node['kind'] : undefined;
  const fromNav = kind === undefined ? undefined : context.navigation?.kinds.find((one) => one.kind === kind)?.statusWorkflow;
  return fromNav ?? null;
}

function isUsableEvidence(entry: EvidenceEntryView): boolean {
  const availability = String(entry.availability ?? '').toUpperCase();
  const historical = String(entry.historicalValidity ?? '').toUpperCase();
  const current = String(entry.currentApplicability ?? '').toUpperCase();
  return availability === 'AVAILABLE' && historical === 'VALID' && current === 'CURRENT';
}

function confirmationEvidenceOfRow(column: Column, row: Readonly<Record<string, unknown>>, workflow: StatusWorkflowView | null): readonly EvidenceEntryView[] {
  const candidateFields = [
    ...(workflow === null ? [] : [workflow.field]),
    ...(column.detailField === undefined ? [] : [column.detailField]),
    ...(Array.isArray(column.detailFields) ? column.detailFields : []),
    'status',
  ];
  let chosen: DetailEntry | undefined;
  for (const fieldName of candidateFields) {
    const entry = detailOf(row, fieldName);
    if (entry !== undefined) { chosen = entry; break; }
  }
  if (chosen === undefined || !Array.isArray(chosen.assertions)) return [];
  const selected = chosen.assertions.filter((item) => item.selected !== false);
  const seen = new Set<string>();
  const collected: EvidenceEntryView[] = [];
  for (const assertion of selected) {
    for (const item of assertion.evidence ?? []) {
      const key = `${item.targetUid ?? ''}\u0000${item.relation ?? ''}\u0000${JSON.stringify(item.locator ?? null)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      collected.push(item);
    }
  }
  return collected;
}

function columnValue(column: Column, row: Readonly<Record<string, unknown>>, context?: SectionContext): unknown {
  if (column.detailField === 'status' && column.format === 'badge' && context !== undefined) {
    const workflow = statusWorkflowOfRow(row, context);
    if (workflow !== null) return detailOf(row, workflow.field)?.value;
  }
  if (column.detailField !== undefined) return detailOf(row, column.detailField)?.value;
  if (Array.isArray(column.detailFields)) {
    for (const name of column.detailFields) {
      const entry = detailOf(row, name);
      if (entry !== undefined && hasValue(entry.value)) return entry.value;
    }
    return undefined;
  }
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
  const recordActions = useRecordActions();
  const [cursors, setCursors] = useState<(string | undefined)[]>([undefined]);
  const [page, setPage] = useState(0);
  const connection = at(data, section.params['path']);
  const rowSource = section.params['rowSource'] as RowSource | undefined;
  const source = rowsFromSource(data, rowSource);
  const total = totalOf(connection ?? source.connection);
  const rows = connection == null ? source.rows : edgesOf(connection);
  const activeConnection = connection ?? source.connection;
  const next = nextOf(activeConnection);
  const isTruncated = typeof activeConnection === 'object' && activeConnection !== null && !Array.isArray(activeConnection)
    && (activeConnection as Record<string, unknown>)['truncated'] === true;
  const rawDeclared = (Array.isArray(section.params['columns']) ? section.params['columns'] : []) as Column[];
  const declared = section.params['autoColumns'] === true ? deriveAutoColumns(rawDeclared, rows, language) : rawDeclared;
  const [qualified, setQualified] = useState<Record<string, string>>({});
  // The rows each visited page held: a template may ask `first: 20` while the component's own default is 50, so the
  // summary counts what the connection answered rather than what a parameter guessed.
  const [sizes, setSizes] = useState<number[]>([]);
  const targetIds = [...new Set(declared.filter(column => column.qualifyByTrail === true).flatMap(column => rows.flatMap(row => edgesOf(columnValue(column, row, context)).flatMap(edge => {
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
      : (column.format === 'links' || column.format === 'chips' ? edgesOf(columnValue(column, row, context)).length > 0 || nextOf(columnValue(column, row, context)).hasNext || totalOf(columnValue(column, row, context)) > 0 : hasValue(columnValue(column, row, context)))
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
  const [unfilteredTotal, setUnfilteredTotal] = useState<number | null>(null);
  const hasWhere = Object.keys(where).length > 0;
  const hasActiveFilter = filterText !== '' || hasWhere;
  useEffect(() => {
    if (!hasWhere) setUnfilteredTotal(total);
  }, [hasWhere, total]);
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
  const compactToolbar = section.params['compactToolbar'] === true;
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
    const variables: Record<string, unknown> = { [`${section.id}_where`]: Object.keys(next).length === 0 ? null : next };
    if (canPage) variables[`${section.id}_after`] = null;
    context.reload(variables);
    setPage(0);
    setCursors([undefined]);
  };
  const askText = (text: string): void => {
    if (!canFilter || searchField === '') return;
    lastAsked.current = text;
    askWhere(searchWhere(where, searchField, text));
  };
  const clearFilters = (): void => {
    setFilterText('');
    lastAsked.current = '';
    askWhere({});
  };
  const askSort = (field: string): void => {
    if (!canSort) return;
    const direction = field === sortField && sortDirection === 'ASC' ? 'DESC' : 'ASC';
    setSortField(field);
    setSortDirection(direction);
    const variables: Record<string, unknown> = { [`${section.id}_orderBy`]: field === '' ? null : [{ field, direction }] };
    if (canPage) variables[`${section.id}_after`] = null;
    context.reload(variables);
    setPage(0);
    setCursors([undefined]);
  };

  const keys = rowKeys(rows, row => {
    const key = rowSource === undefined ? undefined : row[rowSource.key];
    return key == null ? rowKey(row) : JSON.stringify(key);
  });
  const columnKeys = rowKeys(columns, column => JSON.stringify([column.path, column.detailField, column.detailFields, column.format, column.label]));
  const body: ReactNode[][] = rows.map((row) => {
    const href = hrefOf(row) ?? (rowSource === undefined ? undefined : source.links.get(row[rowSource.key]));
    return columns.map((column, index) => {
      const value = columnValue(column, row, context);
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
      if (column.format === 'kind') {
        const kindName = typeof value === 'string' ? value : '';
        if (kindName === '') return localized(column.unspecified, language) ?? <TableMutedDash />;
        const navKind = context.navigation?.kinds.find((one) => one.kind === kindName);
        return <Badge variant="neutral">{navKind?.one ?? kindName}</Badge>;
      }
      if (column.format === 'readiness') {
        const workflow = statusWorkflowOfRow(row, context);
        if (workflow === null || !Array.isArray(workflow.satisfies)) {
          return <Metadata>{t('knowledge.readiness.notDeclared')}</Metadata>;
        }
        const statusEntry = detailOf(row, workflow.field);
        if (statusEntry?.contested === true) {
          return <Badge variant="key">{t('knowledge.readiness.contested')}</Badge>;
        }
        const statusValue = statusEntry?.value;
        if (typeof statusValue !== 'string' || statusValue === '') {
          return <Metadata>{t('knowledge.readiness.statusMissing')}</Metadata>;
        }
        if (!workflow.satisfies.includes(statusValue)) {
          return <Badge variant="outline">{t('knowledge.readiness.notReady')}</Badge>;
        }
        const evidence = confirmationEvidenceOfRow(column, row, workflow);
        if (!evidence.some(isUsableEvidence)) {
          return <Badge variant="key">{t('knowledge.readiness.unverified')}</Badge>;
        }
        return <Badge variant="solid">{t('knowledge.readiness.ready')}</Badge>;
      }
      if (column.format === 'evidence') {
        const workflow = statusWorkflowOfRow(row, context);
        const evidence = confirmationEvidenceOfRow(column, row, workflow);
        if (evidence.length === 0) {
          return <Metadata>{localized(column.unspecified, language) ?? t('knowledge.evidence.none')}</Metadata>;
        }
        const rowTrail = at(row['node'] ?? row, 'trail');
        return <InlineGroup flush>{evidence.map((entry, idx) => {
          const targetObj = entry.target ?? undefined;
          const addr = targetObj == null ? undefined : entityHref(targetObj);
          const loc = entry.locator !== null && typeof entry.locator === 'object' ? entry.locator as Record<string, unknown> : undefined;
          const locText = typeof loc?.['path'] === 'string'
            ? `${String(loc['path'])}${typeof loc['lineStart'] === 'number' ? `:${String(loc['lineStart'])}` : ''}`
            : undefined;
          const label = typeof targetObj?.['label'] === 'string' && targetObj['label'] !== ''
            ? String(targetObj['label'])
            : locText ?? String(entry.targetUid ?? entry.relation ?? '');
          const avail = String(entry.availability ?? '').toUpperCase();
          const hist = String(entry.historicalValidity ?? '').toUpperCase();
          const curr = String(entry.currentApplicability ?? '').toUpperCase();
          const stateBadge = avail === 'UNAVAILABLE'
            ? <Badge variant="attention">{t('knowledge.evidence.unavailable')}</Badge>
            : hist === 'INVALID'
              ? <Badge variant="attention">{t('knowledge.evidence.invalid')}</Badge>
              : curr === 'STALE'
                ? <Badge variant="key">{t('knowledge.evidence.stale')}</Badge>
                : curr === 'ENDED'
                  ? <Badge variant="key">{t('knowledge.evidence.ended')}</Badge>
                  : (avail !== 'AVAILABLE' || hist !== 'VALID' || curr !== 'CURRENT')
                    ? <Badge variant="key">{t('knowledge.evidence.unknown')}</Badge>
                    : null;
          const node = addr !== undefined
            ? <TextLink href={context.base + addr} {...follow(context.open, context.base + addr)}>{label}</TextLink>
            : (locText !== undefined && column.sourceRepositoryKind !== undefined
              ? <RetainedSourceLink context={context} evidence={entry} trail={rowTrail} repositoryKind={column.sourceRepositoryKind} />
              : <Metadata>{label}</Metadata>);
          return <Fragment key={idx}>{idx > 0 ? ' · ' : null}{node}{stateBadge !== null ? <>{' '}{stateBadge}</> : null}</Fragment>;
        })}</InlineGroup>;
      }
      if (column.format === 'problems') {
        const list = Array.isArray(value) ? value as Record<string, unknown>[] : [];
        if (list.length === 0) {
          return <Metadata>{localized(column.unspecified, language) ?? t('knowledge.problemsCell.none')}</Metadata>;
        }
        return <InlineGroup flush>{list.map((problem, idx) => {
          const rule = String(problem['rule'] ?? '');
          const reason = String(problem['reason'] ?? '');
          const key = typeof problem['id'] === 'string' ? problem['id'] : String(idx);
          return <InlineGroup key={key} flush>
            <Badge variant="attention">{rule}</Badge>
            {reason !== '' ? <Metadata>{reason}</Metadata> : null}
          </InlineGroup>;
        })}</InlineGroup>;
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
        ? (localized(column.values[value], language) ?? '')
        : (column.autoKind === 'badge' && typeof value === 'string' && Object.hasOwn(COMMON_VALUE_TOKENS, value)
          ? (localized(COMMON_VALUE_TOKENS[value], language) ?? '') : undefined);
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

      if (column.codeLink === true) {
        if (written === '') return <TableMutedDash />;
        return href !== undefined
          ? <TableCodeLink href={context.base + href} {...follow(context.open, context.base + href)}>{written}</TableCodeLink>
          : <TableCodeText>{written}</TableCodeText>;
      }
      if (column.autoKind === 'badge' || column.format === 'badge') {
        if (written === '') return <TableMutedDash />;
        return <Badge variant={typeof value === 'string' && ACTIVE_STATUS_TOKENS.has(value) ? 'solid' : 'outline'}>{written}</Badge>;
      }
      if (column.autoKind === 'date') {
        return written === '' ? <TableMutedDash /> : <TableDateText>{written}</TableDateText>;
      }
      if (column.autoKind === 'clamped') {
        return written === '' ? <TableMutedDash /> : <TableClampedText>{written}</TableClampedText>;
      }

      // The primary column of a row that is an entity reads as the link to it: a list is where a reader goes next.
      const entity = at(row, column.entityPath);
      const isPrimary = column.primaryTitle === true || (column.entityPath === undefined && index === 0);
      const target = column.entityPath === undefined ? (isPrimary ? href : undefined) : typeof entity === 'object' && entity !== null ? hrefOf({ node: entity }) : undefined;
      const label = target !== undefined
        ? (isPrimary
          ? <TablePrimaryLink href={context.base + target} {...follow(context.open, context.base + target)}>{written}</TablePrimaryLink>
          : <TextLink href={context.base + target} {...follow(context.open, context.base + target)}>{written}</TextLink>)
        : written;
      const flags = column.badges === undefined ? [] : badgeLabels(column, row, language);
      return flags.length === 0 ? label : <InlineGroup flush>{label}{flags.map((flag, at) => <Badge key={at}>{flag}</Badge>)}</InlineGroup>;
    });
  });
  const before = sizes.slice(0, page).reduce((sum, size) => sum + (size ?? 0), 0);
  // The range on screen is bounded by what the graph says the list holds, whatever a page's own rows suggest (ALX-3114).
  const upTo = total > before ? Math.min(before + rows.length, total) : before + rows.length;
  // The connection's own paging state decides: a page before this one or a next page makes a pager.
  const paged = canPage && (page > 0 || next.hasNext || isTruncated);
  const searchProps = {
    value: filterText,
    type: 'search' as const,
    'aria-label': searchLabel,
    placeholder: searchLabel,
    onChange: (event: { target: { value: string } }) => { setFilterText(event.target.value); },
    onKeyDown: (event: { key: string; preventDefault: () => void }) => {
      if (event.key === 'Enter') askText(filterText);
      else if (event.key === 'Escape' && filterText !== '') {
        event.preventDefault();
        setFilterText('');
        askText('');
      }
    },
    'data-testid': 'table-search',
  };
  const searchInput = compactToolbar ? <FilterSearchInput {...searchProps} /> : <Input {...searchProps} />;

  const showCompactToolbar = compactToolbar && canFilter && (total > 0 || hasActiveFilter);
  const countText = hasActiveFilter && unfilteredTotal !== null
    ? t('knowledge.tableCountFiltered', { shown: total, total: unfilteredTotal })
    : t('knowledge.tableCount', { count: total });

  return (
    <>
      {showCompactToolbar ? (
        <FilterBar compact data-testid="table-toolbar">
          {searchField === '' ? null : searchInput}
          {facets.map((facet) => {
            const field = typeof facet.field === 'string' ? facet.field : '';
            const groups = at(data, facet.path) as readonly { readonly key?: unknown; readonly count?: unknown }[] | undefined;
            if (field === '' || groups === undefined || groups.length === 0) return null;
            const active = where[field] as { _eq?: unknown } | undefined;
            const activeValue = active !== undefined && '_eq' in active ? encodeFacetValue(active._eq) : '__all__';
            const options = [
              { value: '__all__', label: t('catalogue.any') },
              ...groups.map((group) => {
                const named = formatValue(group.key, 'text', language) || t('knowledge.tableFacetEmpty');
                return {
                  value: encodeFacetValue(group.key),
                  label: `${named} (${new Intl.NumberFormat(language).format(Number(group.count ?? 0))})`,
                };
              }),
            ];
            return (
              <ChoiceMenu
                key={field}
                label={localized(facet.label, language) ?? field}
                labelled
                value={activeValue}
                options={options}
                testId={`table-facet-${field}`}
                onChange={(chosen) => {
                  const next = { ...where };
                  if (chosen === '__all__') {
                    delete next[field];
                  } else {
                    const matched = groups.find((group) => encodeFacetValue(group.key) === chosen);
                    next[field] = { _eq: matched?.key };
                  }
                  askWhere(next);
                }}
              />
            );
          })}
          {hasActiveFilter ? (
            <Button variant="ghost" size="sm" onClick={clearFilters} data-testid="table-clear">{t('knowledge.tableClear')}</Button>
          ) : null}
          <FilterCount data-testid="table-count">{countText}</FilterCount>
        </FilterBar>
      ) : null}
      {!compactToolbar && headerSearch ? <FilterBar><FilterField>{searchInput}</FilterField></FilterBar> : null}
      {!compactToolbar && canFilter && section.params['searchInHeader'] !== true ? (
        <FilterBar>
          {searchField === '' ? null : (
            <FilterField>
              {localized(filters[0]?.label, language) ?? t('knowledge.tableSearch')}
              {searchInput}
            </FilterField>
          )}
          {searchField === '' ? null : (
            <Button variant="outline" size="sm" onClick={() => askText(filterText)} data-testid="table-find">{t('knowledge.tableFind')}</Button>
          )}
          {Object.keys(where).length === 0 ? null : <Button variant="outline" size="sm" onClick={clearFilters} data-testid="table-clear">{t('knowledge.tableClear')}</Button>}
        </FilterBar>
      ) : null}
      {compactToolbar ? null : facets.map((facet) => {
        const field = typeof facet.field === 'string' ? facet.field : '';
        const groups = at(data, facet.path) as readonly { readonly key?: unknown; readonly count?: unknown }[] | undefined;
        if (field === '' || groups === undefined) return null;
        const active = where[field] as { _eq?: unknown } | undefined;
        return (
          <FilterBar key={field} data-testid={`table-facet-${field}`}>
            <FilterField>{localized(facet.label, language) ?? field}</FilterField>
            {groups.map((group) => {
              const value = group.key;
              // A group whose key the answer omits is not a pressed filter: with no filter active, nothing was chosen by the
              // reader (`undefined === undefined` would otherwise read as chosen).
              const pressed = active !== undefined && active._eq === value;
              // A group whose value the graph does not hold names what it is instead of printing nothing before the count
              // (ALX-3404): «(1 380)» under «Язык» said no more than the number. `formatValue` keeps returning nothing for
              // an absent value, so the label stands where that nothing would — the shape `bars.tsx` already uses.
              const named = formatValue(value, 'text', language) || t('knowledge.tableFacetEmpty');
              return (
                <Button key={encodeFacetValue(value)} variant={pressed ? 'default' : 'ghost'} size="sm" aria-pressed={pressed} data-testid={`table-facet-${field}-${String(value)}`} onClick={() => {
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
      {rows.length > 0 || (!compactToolbar && headerSearch) ? (
        <Table
          data-testid="table"
          aria-busy={context.busy || undefined}
          stickyHeader={section.params['stickyHeader'] === true}
          narrow={columns.length <= 2}
        >
          <TableHeader>
            <TableRow>{columns.map((column, index) => {
              const field = typeof column.sortField === 'string' ? column.sortField : '';
              const label = typeof column.label === 'string' ? column.label : (localized(column.label, language) ?? '');
              const activeSort = canSort && field !== '' && field === sortField;
              const indicator = activeSort ? (sortDirection === 'ASC' ? ' ↑' : ' ↓') : '';
              return (
                <TableHead
                  key={columnKeys[index]}
                  numeric={isNumeric(column)}
                  code={column.codeLink === true}
                  aria-sort={activeSort ? (sortDirection === 'ASC' ? 'ascending' : 'descending') : undefined}
                >
                  {canSort && field !== '' ? (
                    <TableSortButton onClick={() => askSort(field)} data-testid={`table-sort-${field}`}>
                      {label}{indicator}
                    </TableSortButton>
                  ) : label}
                </TableHead>
              );
            })}</TableRow>
          </TableHeader>
          <TableBody>
            {body.map((cells, index) => {
              const anchor = at(rows[index], section.params['rowAnchorPath']);
              const id = typeof anchor === 'string' ? `${String(section.params['rowAnchorPrefix'] ?? '')}${anchor}` : undefined;
              return (
                <TableRow key={keys[index]} id={id}>
                  {cells.map((cell, at2) => (
                    <TableCell
                      key={columnKeys[at2]}
                      numeric={isNumeric(columns[at2]!)}
                      code={columns[at2]?.codeLink === true}
                      primary={columns[at2]?.primaryTitle === true}
                    >
                      {cell}
                    </TableCell>
                  ))}
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      ) : null}
      {rows.length === 0 ? (
        context.busy ? <Paragraph role="status">{t('common.loading')}</Paragraph> : compactToolbar ? (
          hasActiveFilter ? (
            <TableEmptyState
              data-testid="table-empty"
              title={t('knowledge.tableNoMatches')}
              description={t('knowledge.tableNoMatchesHint')}
              actions={
                <Button variant="outline" size="sm" onClick={clearFilters} data-testid="table-reset-filters">
                  {t('knowledge.tableResetFilters')}
                </Button>
              }
            />
          ) : (
            <TableEmptyState
              data-testid="table-empty"
              title={localized(section.params['emptyText'], language) ?? t('knowledge.tableEmpty')}
              description={(recordActions.fillKind !== null || recordActions.openCreate !== null) ? t('knowledge.tableEmptyHint') : undefined}
              actions={(recordActions.fillKind !== null || recordActions.openCreate !== null) ? (
                <>
                  {recordActions.fillKind !== null ? (
                    <Button
                      variant={recordActions.openCreate !== null ? 'outline' : 'default'}
                      size="default"
                      onClick={() => { if (recordActions.fillKind !== null) context.open(prepareAddress([recordActions.fillKind])); }}
                      data-testid="empty-fill-kind"
                    >
                      {t('fillKind.button')}
                    </Button>
                  ) : null}
                  {recordActions.openCreate !== null ? (
                    <Button
                      variant="default"
                      size="default"
                      onClick={(event) => { recordActions.openCreate?.(event.currentTarget); }}
                      data-testid="empty-create-authored"
                    >
                      <PlusIcon size={14} aria-hidden="true" />
                      {t('authored.new')}
                    </Button>
                  ) : null}
                </>
              ) : undefined}
            />
          )
        ) : (
          <Paragraph data-testid="table-empty">{localized(section.params['emptyText'], language) ?? t('knowledge.tableEmpty')}</Paragraph>
        )
      ) : null}
      {isTruncated ? <Paragraph small tone="muted" data-testid="table-truncated">{t('knowledge.tableTruncated', { shown: total })}</Paragraph> : null}
      {rows.length === 0 || !paged ? null : (
        <PaginationBar>
          <PaginationSummary data-testid="pagination-summary">{`${String(before + 1)}–${String(upTo)} / ${new Intl.NumberFormat(language).format(total)}${isTruncated ? '+' : ''}`}</PaginationSummary>
          {canPage ? (
            <>
              <Button size="icon-sm" aria-label={t('knowledge.previousPage')} disabled={page === 0 || context.busy} disabledReason={context.busy ? t('common.loading') : t('common.firstPage')} onClick={() => { askPage(cursors[page - 1], page - 1); }}>{t('common.previousSymbol')}</Button>
              <Button size="icon-sm" aria-label={t('knowledge.nextPage')} disabled={!next.hasNext || context.busy} disabledReason={context.busy ? t('common.loading') : (isTruncated ? t('knowledge.tableTruncatedLastPage') : t('common.lastPage'))} onClick={() => { askPage(next.cursor, page + 1); }}>{t('common.nextSymbol')}</Button>
            </>
          ) : null}
        </PaginationBar>
      )}
    </>
  );
}
