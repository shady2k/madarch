/**
 * The Logs page (madarch-64o5.88, part 3): every log madarch keeps for this product, read through one route with paging,
 * filters and a live tail, drawn by the kit's log viewer. Nothing here is graph data: the page reads `/api/logs`, and
 * its entries are the machine's evidence — a record's message, its place and its stack — in the reader's language for
 * the page's own words only, never for the logs' messages.
 */
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { Alert, AlertDescription } from './ui/alert.js';
import { Card, CardContent, CardHeader, CardTitle } from './ui/card.js';
import { LogViewer, type LogViewerEntry, type LogViewerFilters, type LogViewerLabels } from './ui/log-viewer.js';
import { Metadata, Stack, TextLink } from './ui/typography.js';
import { logsOf, type LogEntryView, type LogsAnswer } from './logs-query.js';
import { runAddress } from '../address.js';
import type { SectionContext } from './types.js';

/** How often a live page reads again: one second, as the run page's own clock. */
const TAIL_MS = 1_000;
/** How many entries one page asks for. */
const PAGE = 200;

/** The counters a record states, in the reader's words and in the order they are read. */
const EVIDENCE_COUNTERS: readonly { readonly field: string; readonly key: string }[] = [
  { field: 'vertices', key: 'logs.evidence.vertices' },
  { field: 'edges', key: 'logs.evidence.edges' },
  { field: 'files', key: 'logs.evidence.files' },
  { field: 'bytes', key: 'logs.evidence.bytes' },
];

/**
 * The evidence one row states beside its sentence (ALX-3148, item 8): the plugin or the unit the record belongs to, how
 * long it took, and what it wrote — every figure the record itself carries. Undefined when it carries none of them, so a
 * plain sentence keeps its row as it was.
 */
function evidenceOf(entry: LogEntryView, t: TFunction): string | undefined {
  const parts: string[] = [];
  const plugin = entry.fields['name'];
  if (plugin !== undefined && plugin !== '') parts.push(plugin);
  if (entry.unit !== null && entry.unit !== '' && entry.unit !== plugin) parts.push(entry.unit);
  const ms = entry.fields['ms'];
  if (ms !== undefined && ms !== '') parts.push(t('logs.evidence.ms', { value: ms }));
  for (const counter of EVIDENCE_COUNTERS) {
    const value = entry.fields[counter.field];
    if (value !== undefined && value !== '') parts.push(t(counter.key, { value }));
  }
  return parts.length === 0 ? undefined : parts.join(' · ');
}

/**
 * What the whole text of a row is, in the reader's words: an error's stack, what an agent answered, a plugin's own
 * output (ALX-3148, item 8) — a reader opens the text knowing what it holds.
 */
function detailLabelOf(entry: LogEntryView, t: TFunction): string | undefined {
  if (entry.detail === null) return undefined;
  if (entry.level === 'error') return t('logs.detail.error');
  if (entry.source === 'agent') return entry.code === 'agent-returned' ? t('logs.detail.answer') : t('logs.detail.exchange');
  if (entry.source === 'plugin') return t('logs.detail.output');
  return t('logs.detail.text');
}

/** The moment a `datetime-local` value names, in epoch milliseconds. */
function momentOf(value: string): number | undefined {
  if (value === '') return undefined;
  const at = Date.parse(value);
  return Number.isFinite(at) ? at : undefined;
}

/**
 * What an address asks the page for, from its query: the run page's journal opens the page filtered to one run, a text,
 * a level and a source, so the row a failure names is the one the reader lands on — and the trace, which the reader
 * reaches from the run's own link, is opened by its source instead of waiting behind «Все» (ALX-3959).
 */
function askedOf(): { readonly run: string; readonly query: string; readonly level: string; readonly source: string } {
  try {
    const query = new URLSearchParams(window.location.search);
    return { run: query.get('run') ?? '', query: query.get('q') ?? '', level: query.get('level') ?? '', source: query.get('source') ?? '' };
  } catch {
    return { run: '', query: '', level: '', source: '' };
  }
}

/** What the page holds: the last answer's own lists, the rows it shows, and how many entries it has read at all. */
interface HeldLogs {
  readonly answer: LogsAnswer;
  readonly entries: readonly LogEntryView[];
  readonly scanned: number;
}

/**
 * One answer merged into what the page holds (ALX-3478, finding 3): its rows once — a repeat of the same window, or a page
 * read again, adds no row twice — and its own `scanned`, which counts the entries its window read, cut ones included. Two
 * answers that overlap read the same entries, so the page states the greatest number it has read, never the sum: the count
 * is of entries read once, and the rows shown are never more than they.
 */
function mergedLogs(held: HeldLogs | null, answer: LogsAnswer, at: 'start' | 'end'): HeldLogs {
  const kept = held?.entries ?? [];
  const known = new Set(kept.map((entry) => entry.id));
  const added = answer.entries.filter((entry) => !known.has(entry.id));
  const entries = at === 'end' ? [...kept, ...added] : [...added, ...kept];
  return {
    // A tail answer asks only for the entries after the newest one, so the page's `more` stays the page's own; a truncation
    // any answer reports stands.
    answer: { ...answer, more: at === 'end' ? held?.answer.more ?? answer.more : answer.more, truncated: held?.answer.truncated === true || answer.truncated },
    entries,
    scanned: Math.max(held?.scanned ?? 0, answer.scanned, entries.length),
  };
}

/** One page of the logs, with the kit's viewer. */
function LogsView({ base, initialRun, initialSource, open, locale, title }: { readonly base: string; readonly initialRun: string; readonly initialSource: string; readonly open?: (path: string) => void; readonly locale: string; readonly title: boolean }): ReactElement {
  const { t } = useTranslation();
  const [filters, setFilters] = useState<LogViewerFilters>(() => {
    const asked = askedOf();
    return { source: initialSource === '' ? asked.source : initialSource, level: asked.level, run: initialRun === '' ? asked.run : initialRun, from: '', to: '', query: asked.query };
  });
  const [live, setLive] = useState(true);
  const [held, setHeld] = useState<HeldLogs | null>(null);
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState<string | null>(null);
  const [query, setQuery] = useState(() => askedOf().query);
  // The page's own generation: a read that answers after the filters moved writes nothing (a log page is read as it is
  // now, never as it was a moment ago).
  const generation = useRef(0);
  // The text filter is typed into: its read waits for the typing to stop.
  useEffect(() => {
    const timer = setTimeout(() => { setQuery(filters.query.trim()); }, 250);
    return () => { clearTimeout(timer); };
  }, [filters.query]);
  const asked = (before?: number, after?: number): Parameters<typeof logsOf>[1] => ({
    ...(filters.source === '' ? {} : { sources: filters.source }),
    ...(filters.level === '' ? {} : { level: filters.level }),
    ...(filters.run === '' ? {} : { run: filters.run }),
    ...(query === '' ? {} : { q: query }),
    ...(momentOf(filters.from) === undefined ? {} : { from: momentOf(filters.from) }),
    ...(momentOf(filters.to) === undefined ? {} : { before: momentOf(filters.to) }),
    ...(before === undefined ? {} : { before }),
    ...(after === undefined ? {} : { from: after }),
    limit: PAGE,
  });
  // The filters moved: the list starts again from the newest page.
  useEffect(() => {
    const mine = generation.current += 1;
    setLoading(true);
    setFailure(null);
    const controller = new AbortController();
    logsOf(base, asked(), controller.signal).then(
      (answer) => { if (generation.current === mine) { setHeld(mergedLogs(null, answer, 'end')); setLoading(false); } },
      (error: unknown) => { if (generation.current === mine) { setFailure(error instanceof Error ? error.message : String(error)); setLoading(false); } },
    );
    return () => { controller.abort(); };
  }, [base, filters.source, filters.level, filters.run, filters.from, filters.to, query]);
  // The live tail: the entries after the newest one this page holds are asked for each second and added to its end.
  useEffect(() => {
    if (!live) return;
    const controller = new AbortController();
    const timer = setInterval(() => {
      const newest = (held?.entries ?? []).reduce<number | undefined>((newestHeld, entry) => (entry.at === null ? newestHeld : newestHeld === undefined || entry.at > newestHeld ? entry.at : newestHeld), undefined);
      if (newest === undefined) return;
      const mine = generation.current;
      logsOf(base, asked(undefined, newest), controller.signal).then(
        (answer) => {
          if (generation.current !== mine || answer.entries.length === 0) return;
          // Each answer adds the entries it read and the count it read them at, once: two answers of one window (a slow
          // request answered twice) state the same entries, and the page counts them once (ALX-3478, finding 3).
          setHeld((current) => mergedLogs(current, answer, 'end'));
        },
        () => undefined,
      );
    }, TAIL_MS);
    return () => { clearInterval(timer); controller.abort(); };
  }, [live, base, filters.source, filters.level, filters.run, filters.from, filters.to, query, held?.entries.length]);
  const older = (): void => {
    const first = (held?.entries ?? []).find((entry) => entry.at !== null);
    if (first?.at === null || first?.at === undefined) return;
    const mine = generation.current;
    setLoading(true);
    logsOf(base, asked(first.at)).then(
      (answer) => {
        if (generation.current !== mine) return;
        setHeld((current) => mergedLogs(current, answer, 'start'));
        setLoading(false);
      },
      (error: unknown) => { if (generation.current === mine) { setFailure(error instanceof Error ? error.message : String(error)); setLoading(false); } },
    );
  };
  const labels: LogViewerLabels = {
    source: t('logs.filters.source'), level: t('logs.filters.level'), run: t('logs.filters.run'),
    from: t('logs.filters.from'), to: t('logs.filters.to'), search: t('logs.filters.search'), all: t('logs.filters.all'), sourcesAll: t('logs.filters.sourcesAll'),
    older: t('logs.filters.older'), empty: t('logs.empty'), loading: t('logs.loading'),
    follow: t('logs.filters.follow'), pause: t('logs.filters.pause'), copy: t('logs.filters.copy'), copied: t('logs.filters.copied'),
    context: t('logs.filters.context'), details: t('logs.filters.details'), quoted: t('logs.quoted'),
    dateTime: {
      none: t('logs.dateTime.none'), title: t('logs.dateTime.title'), clear: t('logs.dateTime.clear'), done: t('logs.dateTime.done'),
      hour: t('logs.dateTime.hour'), minute: t('logs.dateTime.minute'), second: t('logs.dateTime.second'),
      previous: t('logs.dateTime.previous'), next: t('logs.dateTime.next'), close: t('logs.dateTime.close'),
    },
    levels: { debug: t('logs.level.debug'), info: t('logs.level.info'), warn: t('logs.level.warn'), error: t('logs.level.error') },
  };
  const view = (entry: LogEntryView): LogViewerEntry => {
    // The engine sends an event's code and its arguments: the page words it. Any other text — a plugin's standard
    // error, the store's log, an engine message no locale covers — stands as it was written and is drawn as a quotation.
    const worded = entry.code == null ? '' : t(`logs.event.${entry.code}`, { ...entry.arguments, defaultValue: '' });
    // The evidence and what its whole text is, read once: both are the page's own words over the record's fields.
    const evidence = evidenceOf(entry, t);
    const detailLabel = detailLabelOf(entry, t);
    return {
      id: entry.id,
      at: entry.at === null ? null : new Date(entry.at).toISOString(),
      level: entry.level,
      source: t(`logs.source.${entry.source}`, { defaultValue: entry.source }),
      run: entry.run,
      unit: entry.unit,
      message: worded === '' ? entry.message : worded,
      ...(worded === '' || worded === entry.message ? {} : { raw: entry.message }),
      quoted: entry.quoted === true,
      detail: entry.detail,
      ...(detailLabel === undefined ? {} : { detailLabel }),
      ...(evidence === undefined ? {} : { evidence }),
      fields: {
        ...(entry.file === null ? {} : { file: entry.line === null ? entry.file : `${entry.file}:${String(entry.line)}` }),
        ...(entry.path === null ? {} : { path: entry.path }),
        ...(entry.cut ? { cut: t('logs.cut') } : {}),
        ...entry.fields,
      },
    };
  };
  const sources = (held?.answer.sources ?? []).map((source) => ({ value: source, label: t(`logs.source.${source}`, { defaultValue: source }) }));
  const runs = (held?.answer.runs ?? []).map((run) => ({ value: run, label: run }));
  const entries = held?.entries ?? [];
  const shown = entries.length;
  return (
    <Stack layout="page" data-testid="logs-page" aria-busy={loading || undefined}>
      <Card>
        {title ? <CardHeader><CardTitle>{t('logs.title')}</CardTitle></CardHeader> : null}
        <CardContent>
          <Metadata>{t('logs.intro')}</Metadata>
          {failure === null ? null : <Alert variant="problem" data-testid="logs-failure"><AlertDescription>{t('logs.readFailed', { message: failure })}</AlertDescription></Alert>}
          {filters.run === '' ? null : <Metadata data-testid="logs-run-link">{' '}<TextLink href={base + runAddress(filters.run)} onClick={(event) => {
            event.preventDefault();
            if (open === undefined) window.location.assign(base + runAddress(filters.run));
            else open(runAddress(filters.run));
          }}>{t('logs.openRun')}</TextLink></Metadata>}
          <LogViewer
            entries={entries.map(view)}
            filters={filters}
            onFilters={setFilters}
            sources={sources}
            runs={runs}
            labels={labels}
            live={live}
            onLive={setLive}
            loading={loading}
            more={held?.answer.more === true}
            onOlder={older}
            summary={`${t('logs.summary', { shown, scanned: held?.scanned ?? 0 })}${held?.answer.truncated === true ? ` · ${t('logs.truncated')}` : ''}`}
            locale={locale}
          />
        </CardContent>
      </Card>
    </Stack>
  );
}

/** The reader's language, as the page draws its own words and its moments in it. */
function languageOf(given: string | undefined, resolved: string | undefined): string {
  if (given !== undefined && given !== '') return given;
  return (resolved ?? 'en').startsWith('ru') ? 'ru' : 'en';
}

/** The Logs page as a product template (`/p/logs`). The address's `run` binds the page's own variable. */
export function LogsSection({ context }: { readonly context: SectionContext }): ReactElement {
  const { i18n } = useTranslation();
  const bound = context.variables['run'];
  return <LogsView base={context.base} initialRun={typeof bound === 'string' ? bound : askedOf().run} initialSource={askedOf().source} open={context.open} locale={languageOf(context.language, i18n.resolvedLanguage)} title={false} />;
}
