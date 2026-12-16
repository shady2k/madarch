/**
 * A file's text (madarch-u3vw.16, decision 0037): the page asks for line ranges, and the server answers them by the blob
 * id the graph holds — read from git's object store through the git plugin, never from a working copy. A Markdown file
 * opens rendered by the same component the Sources page draws documents with, with a Rendered / Source switch the reader
 * keeps; every other text file opens as source with line numbers, a soft-wrap switch and the page's full width, loaded in
 * ranges as the reader scrolls, with the whole file one press away.
 *
 * The ranges are pinned to one revision (the owner's review of madarch-u3vw.16): the first answer names the blob, every
 * later request names it too, and an answer from another blob restarts the view and says so. A range the server cut at its
 * byte bound says where it continues, and the page asks from there; nothing is dropped silently. The loaded text belongs
 * to the file it was read for: navigating to another file starts the view again.
 */
import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, AlertDescription } from './ui/alert.js';
import { Button } from './ui/button.js';
import { Metadata, Paragraph, Stack } from './ui/typography.js';
import { SegmentedChoice } from './ui/segmented-choice.js';
import { FileSource } from './ui/drawing.js';
import { FileCard, FileCardActions, FileCardBody, FileCardHeader } from './ui/file-card.js';
import { postQuery } from '../client.js';
import { grammarOf, highlightLines, plainLines, type HighlightedLine } from './file-highlight.js';
import { at, formatValue, localized } from './format.js';
import { TextSection } from './text.js';
import type { SectionContext } from './types.js';

/** The view a Markdown file opens in, kept per reader. */
const VIEW_KEY = 'madarch-file-text-view';
/** The most lines a range asks for. */
const FIRST_LINES = 400;

function storedView(): 'rendered' | 'source' {
  try {
    const held = window.localStorage.getItem(VIEW_KEY);
    return held === 'source' ? 'source' : 'rendered';
  } catch {
    return 'rendered';
  }
}

/** The text of one file as the graph answers it (decision 0037): the lines asked for, and the blob they stand on. */
interface FileTextAnswer {
  readonly text: string;
  readonly lines: number;
  readonly bytes: number;
  readonly binary: boolean;
  readonly blob: string;
  readonly from: number;
  readonly language?: string;
  readonly complete: boolean;
  readonly moved?: boolean;
  readonly next: { readonly line: number; readonly column: number } | null;
}

/** One file's text, asked of the graph: a page's data is read through the one read API. */
const SOURCE_QUERY = `query Source($repository: String!, $path: String!, $from: Int, $to: Int, $fromColumn: Int, $blob: String) {
  source(repository: $repository, path: $path, from: $from, to: $to, fromColumn: $fromColumn, blob: $blob) {
    text lines bytes binary blob from language complete moved next { line column }
  }
}`;

async function sourceText(base: string, ask: { readonly repository: string; readonly path: string; readonly from: number; readonly to?: number; readonly fromColumn?: number; readonly blob?: string }): Promise<FileTextAnswer> {
  const answer = await postQuery<{ source: FileTextAnswer | null }>(base, SOURCE_QUERY, {
    repository: ask.repository, path: ask.path, from: ask.from,
    ...(ask.to === undefined ? {} : { to: ask.to }),
    ...(ask.fromColumn === undefined ? {} : { fromColumn: ask.fromColumn }),
    ...(ask.blob === undefined ? {} : { blob: ask.blob }),
  });
  if (answer.offline === true) throw new Error('offline');
  const held = answer.errors[0]?.message;
  if (held !== undefined) throw new Error(held);
  if (answer.data?.source == null) throw new Error('the graph holds no text of this file');
  return answer.data.source;
}

/** Whether a path names a Markdown file: its own suffix, never a pattern over the whole path. */
const isMarkdown = (path: string): boolean => ['.md', '.markdown', '.mdx'].some((suffix) => path.toLowerCase().endsWith(suffix));

/** Where the next range continues: a line, and inside it a column when a line was cut at the byte bound. */
interface Cursor {
  readonly line: number;
  readonly column: number;
}

export function FileTextSection({ context }: { readonly context: SectionContext }): ReactElement {
  const { t } = useTranslation();
  const repository = at(context.data, context.section.params['repositoryPath']);
  const path = at(context.data, context.section.params['pathPath']);
  // The graph's language decides the grammar; a file the graph names no language for falls back to its path's extension.
  const graphLanguage = at(context.data, context.section.params['languagePath']);
  const chunk = typeof context.section.params['chunk'] === 'number' ? context.section.params['chunk'] : FIRST_LINES;
  const [answer, setAnswer] = useState<FileTextAnswer | null>(null);
  const [lines, setLines] = useState<readonly HighlightedLine[]>([]);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [moved, setMoved] = useState(false);
  /** The file's whole text is being read for an action that needs all of it: copy or download. */
  const [wholly, setWholly] = useState<'copy' | 'download' | null>(null);
  const [downloadFailed, setDownloadFailed] = useState(false);
  const [copied, setCopied] = useState<'done' | 'failed' | null>(null);
  const hash = window.location.hash;
  const line = Number(hash.slice(2));
  const anchor = Number.isSafeInteger(line) && line > 0 && hash === `#L${line}` ? line : undefined;
  const [view, setView] = useState<'rendered' | 'source'>(() => anchor === undefined ? storedView() : 'source');
  const scrolledTo = useRef<number | undefined>(undefined);
  const [wrap, setWrap] = useState(true);
  const continuation = useRef<HTMLDivElement | null>(null);
  const box = useRef<HTMLDivElement | null>(null);
  /** The text loaded so far, as the server answered it: ranges continue exactly where the last one stopped. */
  const loaded = useRef('');
  /** The blob the view is pinned to: the first answer names it, and every later request names it too. */
  const blob = useRef<string | null>(null);
  /** Where the next range continues, or null when the blob is loaded to its end. */
  const cursor = useRef<Cursor | null>(null);
  /** The load in flight, so a scroll never asks twice for the same range. */
  const inFlight = useRef(false);
  /** A generation of one file's view: a highlight that answers for an older one does not replace the lines. */
  const generation = useRef(0);
  const markdown = typeof path === 'string' && isMarkdown(path);

  const reset = useCallback((): void => {
    generation.current += 1;
    loaded.current = '';
    blob.current = null;
    cursor.current = null;
    inFlight.current = false;
    setAnswer(null);
    setLines([]);
    setFailure(null);
    setMoved(false);
    setDownloadFailed(false);
    setCopied(null);
  }, []);

  const load = useCallback(async (from: number, column: number, restart: boolean): Promise<void> => {
    if (typeof repository !== 'string' || typeof path !== 'string') return;
    if (inFlight.current) return;
    inFlight.current = true;
    const view_ = generation.current;
    setBusy(true);
    try {
      const held = await sourceText(context.base, {
        repository, path, from, fromColumn: column === 1 ? undefined : column, to: from + chunk - 1,
        ...(blob.current === null ? {} : { blob: blob.current }),
      });
      if (view_ !== generation.current) return;
      // A cut range names where it continues; a whole range ends the blob.
      const cut = held.complete === false && held.next !== null && held.next !== undefined ? held.next : null;
      const starts = restart || held.moved === true || held.from === 1;
      loaded.current = starts ? held.text : loaded.current + held.text;
      blob.current = held.blob;
      cursor.current = cut;
      setAnswer(held);
      setMoved(held.moved === true);
      setFailure(null);
      // The lines stand at once, plain; the highlighter's tokens replace the whole view when it has answered.
      setLines(plainLines(loaded.current));
      const language = grammarOf(typeof graphLanguage === 'string' ? graphLanguage : held.language, path);
      const highlighted = await highlightLines(loaded.current, language);
      if (view_ !== generation.current) return;
      setLines(highlighted);
    } catch (error) {
      if (view_ !== generation.current) return;
      setFailure(error instanceof Error ? error.message : String(error));
      cursor.current = null;
    } finally {
      if (view_ === generation.current) { inFlight.current = false; setBusy(false); }
    }
  }, [context.base, repository, path, chunk, graphLanguage]);

  // The view belongs to one file: another file of the same page starts at its first range, with nothing of the old one.
  useEffect(() => {
    reset();
    scrolledTo.current = undefined;
    void load(1, 1, true);
  }, [load, reset]);

  useEffect(() => {
    scrolledTo.current = undefined;
    if (anchor !== undefined) setView('source');
  }, [anchor]);
  useEffect(() => {
    if (anchor === undefined || scrolledTo.current === anchor || answer === null || view !== 'source' || anchor > answer.lines) return;
    const row = box.current?.querySelector(`#L${anchor}`);
    if (row !== null && row !== undefined) {
      scrolledTo.current = anchor;
      row.scrollIntoView({ block: 'center' });
    } else if (!busy && cursor.current !== null) {
      void load(cursor.current.line, cursor.current.column, false);
    }
  }, [anchor, answer, busy, lines.length, load, view]);

  const more = useCallback((): void => {
    const next = cursor.current;
    if (next === null || busy) return;
    void load(next.line, next.column, false);
  }, [busy, load]);

  // Use the page's scroll, so the code surface needs only its horizontal scroll when wrapping is off.
  useEffect(() => {
    const target = continuation.current;
    if (target === null || busy || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) more();
    }, { rootMargin: '0px 0px 400px' });
    observer.observe(target);
    return () => observer.disconnect();
  }, [answer, busy, more, view]);

  if (typeof repository !== 'string' || typeof path !== 'string') {
    // A section that holds no answer of its own names no address: it says the sentence its template gave it, rather than
    // asking the reader for an address the section never had (ALX-2621, finding 6).
    return (
      <Paragraph data-testid="file-text-unaddressed">
        {localized(context.section.params['emptyText'], context.language) ?? t('knowledge.fileText.unaddressed')}
      </Paragraph>
    );
  }
  if (failure !== null) {
    return <Alert variant="problem" data-testid="file-text-error"><AlertDescription>{failure}</AlertDescription></Alert>;
  }
  if (answer === null) return <Metadata role="status" data-testid="file-text-loading">{t('knowledge.fileText.loading')}</Metadata>;
  if (answer.binary) {
    return <Paragraph data-testid="file-text-binary">{t('knowledge.fileText.binary', { path, bytes: new Intl.NumberFormat(context.language).format(answer.bytes) })}</Paragraph>;
  }
  // The whole file, read in the same bounded ranges rather than one unbounded answer: the view holds the ranges it has
  // drawn, so an action that speaks for the file never copies what happens to be loaded (ALX-3062).
  const wholeText = async (): Promise<string> => {
    let text = '';
    let from = 1;
    let column: number | undefined;
    for (;;) {
      const held = await sourceText(context.base, { repository, path, from, ...(column === undefined ? {} : { fromColumn: column }) });
      text += held.text;
      if (held.complete !== false || held.next === null || held.next === undefined) break;
      from = held.next.line;
      column = held.next.column === 1 ? undefined : held.next.column;
    }
    return text;
  };
  const download = async (): Promise<void> => {
    // The whole file is one press away.
    if (wholly !== null) return;
    setWholly('download');
    setDownloadFailed(false);
    try {
      const text = await wholeText();
      const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = path.split('/').at(-1) ?? 'file.txt';
      anchor.click();
      URL.revokeObjectURL(url);
    } catch {
      setDownloadFailed(true);
    } finally {
      setWholly(null);
    }
  };
  // Copy reads the file to its end before it writes anything: a reader who copies gets the file, or a sentence saying it
  // was not copied — never the ranges that happened to be drawn.
  const copy = async (): Promise<void> => {
    if (wholly !== null) return;
    setWholly('copy');
    setCopied(null);
    try {
      const text = await wholeText();
      if (navigator.clipboard === undefined) throw new Error('no clipboard');
      await navigator.clipboard.writeText(text);
      setCopied('done');
    } catch {
      setCopied('failed');
    } finally {
      setWholly(null);
    }
  };
  return (
    <FileCard data-testid="file-text" aria-busy={busy || undefined}>
      {/* The card's own 40px header: the view's switch on the left beside the file's kind and size, the file's actions on
          the right, every control of the row one 26px height (ALX-3062). */}
      <FileCardHeader>
        {markdown ? (
          <SegmentedChoice
            label={t('knowledge.fileText.view')}
            testId="file-text-view"
            value={view}
            options={[{ value: 'rendered', label: t('knowledge.fileText.rendered'), testId: 'file-text-view-rendered' }, { value: 'source', label: t('knowledge.fileText.source'), testId: 'file-text-view-source' }]}
            onChange={(next) => { const held = next === 'source' ? 'source' : 'rendered'; setView(held); try { window.localStorage.setItem(VIEW_KEY, held); } catch { /* no storage */ } }}
          />
        ) : null}
        <Metadata data-testid="file-text-meta">
          {t('knowledge.fileText.meta', {
            kind: markdown ? t('knowledge.fileText.markdown') : (answer.language ?? t('knowledge.fileText.text')),
            lines: new Intl.NumberFormat(context.language).format(answer.lines),
            size: formatValue(answer.bytes, 'bytes', context.language),
          })}
        </Metadata>
        <FileCardActions>
          {/* «Без переноса» belongs to the source view: the rendered Markdown has no lines to wrap (ALX-3062). */}
          {markdown && view === 'rendered' ? null : <Button variant="ghost" size="sm" aria-pressed={!wrap} onClick={() => setWrap(!wrap)} data-testid="file-text-wrap">{t(wrap ? 'knowledge.fileText.noWrap' : 'knowledge.fileText.wrap')}</Button>}
          <Button variant="ghost" size="sm" disabled={wholly !== null} disabledReason={t('knowledge.fileText.whole')} onClick={() => void copy()} data-testid="file-text-copy">{copied === 'done' ? t('knowledge.fileText.copied') : t('knowledge.fileText.copy')}</Button>
          <Button variant="ghost" size="sm" disabled={wholly !== null} disabledReason={t('knowledge.fileText.whole')} onClick={() => void download()} data-testid="file-text-download">{t('knowledge.fileText.download')}</Button>
        </FileCardActions>
      </FileCardHeader>
      <FileCardBody source={!(markdown && view === 'rendered')} data-testid="file-text-body">
        {wholly === null ? null : <Metadata role="status" data-testid="file-text-whole">{t('knowledge.fileText.whole')}</Metadata>}
        {downloadFailed ? <Alert variant="problem"><AlertDescription>{t('knowledge.fileText.downloadFailed')}</AlertDescription></Alert> : null}
        {copied === null ? null : (
          <Metadata role="status" data-testid="file-text-copy-status">
            {copied === 'done' ? t('knowledge.fileText.copiedStatus') : t('knowledge.fileText.copyFailed')}
          </Metadata>
        )}
        {moved ? <Metadata data-testid="file-text-moved">{t('knowledge.fileText.moved')}</Metadata> : null}
        {answer.text === '' ? <Paragraph data-testid="file-text-empty">{localized(context.section.params['emptyText'], context.language) ?? t('knowledge.fileText.empty')}</Paragraph>
          : markdown && view === 'rendered' ? (
          <Stack data-testid="file-text-rendered">
            {/* The very component the Sources page draws a document with, fed the file's text (madarch-u3vw.16). */}
            <TextSection context={{ ...context, data: { text: answer.text }, section: { ...context.section, params: { path: 'text' } } }} />
          </Stack>
        ) : (
          <FileSource
            ref={box}
            lines={lines}
            wrap={wrap}
            data-testid="file-text-source"
          />
        )}
        {answer.complete === false && cursor.current !== null ? (
          <FileCardActions ref={markdown && view === 'rendered' ? undefined : continuation}>
            <Metadata data-testid="file-text-cut">{t('knowledge.fileText.cut', { line: new Intl.NumberFormat(context.language).format(cursor.current.line), column: new Intl.NumberFormat(context.language).format(cursor.current.column) })}</Metadata>
            {markdown && view === 'rendered' ? null : <Button size="sm" variant="outline" disabled={busy} disabledReason={t('knowledge.fileText.loading')} onClick={more}>{t('knowledge.source.more')}</Button>}
          </FileCardActions>
        ) : null}
        {busy && !(markdown && view === 'rendered') ? <Metadata role="status">{t('knowledge.fileText.loading')}</Metadata> : null}
      </FileCardBody>
    </FileCard>
  );
}
