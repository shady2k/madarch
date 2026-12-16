/**
 * The diagram of the page's entity (decision 0036, sections 7 and 8): the server renders the picture — the neighbourhood
 * at a depth, an edge and its inverse drawn once, more than `aggregateAbove` neighbours of one kind folded into one node
 * with the count — and this section only shows it: LikeC4's interactive runtime over the server's computed view,
 * Mermaid's own renderer over the server's source, and archify's interactive page the server made. A press on a node in
 * any tab walks to the entity's page. Nothing here lays anything out.
 *
 * The whole frame — the renderer control, «На весь экран», and the loading, empty and failed states — is one shell for
 * every diagram of the wiki (`diagram-shell.tsx`, ALX-2962). A database or table page draws its projected ERD through
 * the same shell with the engines it supports: archify's own page and Mermaid's `erDiagram` text.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { titleIn, valueAt, type LocalizedText } from '../../../../src/page-contract/index.js';
import { withSpan } from '../trace.js';
import { useConnection } from '../connection.js';
import { Alert, AlertDescription } from './ui/alert.js';
import { Button } from './ui/button.js';
import { InlineGroup } from './ui/typography.js';
import { DefinitionList, DefinitionTerm, DefinitionValue, Metadata, Paragraph, SectionTitle, Stack, TextLink } from './ui/typography.js';
import { LikeC4Pane } from './diagram-panes/likec4-pane.js';
import { MermaidPane } from './diagram-panes/mermaid-pane.js';
import { ArchifyPane } from './diagram-panes/archify-pane.js';
import type { LikeC4Answer, MermaidAnswer } from './diagram-types.js';
import { DiagramShell, useDiagramEngine, type DiagramEngine, type DiagramEngineId, type DiagramStatus } from './diagram-shell.js';
import type { DiagramConstraint, DiagramEndpoint } from '../../../../src/page-contract/diagram-links.js';
import { entityAddress } from '../address.js';
import { at } from './format.js';
import { follow } from './relations.js';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/table.js';
import { RelationSource, RetainedSourceLink } from './source.js';
import type { SectionContext } from './types.js';

/**
 * Every renderer the page's diagrams can draw with, stated once (ALX-2806, finding 6: the architecture check reads this
 * array for the renderer choices, so a renderer joins here and nowhere else). A view states the subset it draws, in the
 * order its control shows them, and the first of them is its default.
 */
const TABS: readonly DiagramEngine[] = [
  { id: 'likec4', label: 'LikeC4' },
  { id: 'mermaid', label: 'Mermaid' },
  { id: 'archify', label: 'archify' },
];

/** The engines a view names, in its own order: a name the wiki cannot draw breaks the build, not a reader's page. */
function enginesNamed(...ids: readonly DiagramEngineId[]): readonly DiagramEngine[] {
  return ids.map((id) => {
    const engine = TABS.find((one) => one.id === id);
    if (engine === undefined) throw new Error(`${import.meta.path}:1: the page names the renderer ${id}, and the wiki draws ${TABS.map((one) => one.id).join(', ')}`);
    return engine;
  });
}

/** The engines a neighbourhood picture has: the server draws all three, so the reader chooses freely. */
const NEIGHBOURHOOD_ENGINES = TABS;

/**
 * The engines a projected ERD has: archify's own page is its default, Mermaid's text is the alternative. LikeC4 joins
 * this list when the server can project one section into its view, and the shell needs nothing else.
 */
const ERD_ENGINES = enginesNamed('archify', 'mermaid');

export function DiagramSection({ context }: { readonly context: SectionContext }): ReactElement | null {
  if (diagramDrawsNothing(context.section.params, context.data)) return null;
  if (context.section.params['variant'] === 'erd') {
    return <ProjectedDiagram key={JSON.stringify([context.base, context.subject, context.section.id, context.language, context.role, context.routeParams])} context={context} />;
  }
  return <NeighbourhoodDiagram context={context} />;
}

/** Whether a value says the entity holds at least one of the links a section was declared to need. */
function holdsLinks(value: unknown): boolean {
  if (value === null || value === undefined || value === '') return false;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'number') return value > 0;
  if (typeof value === 'object') {
    const held = value as Record<string, unknown>;
    if (typeof held['totalCount'] === 'number') return held['totalCount'] > 0;
    if (Array.isArray(held['edges'])) return held['edges'].length > 0;
    return true;
  }
  return true;
}

/**
 * Whether a diagram section stands at all: a template that names `hideWhenEmpty` paths draws its picture only while one
 * of them says the links exist, so a column with no foreign key, no reference and no index gets no frame and no title
 * over nothing (ALX-3114). The template's own declaration decides, not a guess at what a picture would hold.
 */
export function diagramDrawsNothing(params: Readonly<Record<string, unknown>>, data: unknown): boolean {
  const declared = params['hideWhenEmpty'];
  if (declared === undefined) return false;
  const paths = Array.isArray(declared) ? declared : [declared];
  return !paths.some(path => typeof path === 'string' && holdsLinks(at(data, path)));
}

interface DiagramFailure {
  readonly failed: string;
  readonly place?: string;
}

const isFailure = (answer: unknown): answer is DiagramFailure =>
  typeof answer === 'object' && answer !== null && 'failed' in answer;

function NeighbourhoodDiagram({ context }: { readonly context: SectionContext }): ReactElement {
  const { t } = useTranslation();
  const [engine, choose] = useDiagramEngine(NEIGHBOURHOOD_ENGINES);
  const id = typeof valueAt(context.data, 'id') === 'string' ? String(valueAt(context.data, 'id')) : '';
  const depth = typeof context.section.params['depth'] === 'number' ? context.section.params['depth'] : 1;
  const aggregateAbove = typeof context.section.params['aggregateAbove'] === 'number' ? context.section.params['aggregateAbove'] : 12;
  // A renderer that fails hands the picture to the next one, and the page says which one drew it (madarch-64o5.134).
  const [answers, setAnswers] = useState<Record<string, LikeC4Answer | MermaidAnswer | DiagramFailure>>({});
  const [root, setRoot] = useState<HTMLElement | null>(null);
  // The reads this picture holds open: a page that leaves it cancels them, so no answer outlives the surface (ALX-3119).
  const stops = useRef(new Set<AbortController>());
  useEffect(() => { setRoot(document.getElementById('root')); }, []);
  const address = useMemo(() => {
    const query = new URLSearchParams({ entity: id, depth: String(depth), aggregateAbove: String(aggregateAbove), lang: context.language });
    return (format: DiagramEngineId): string => `${context.base}/render/diagram?${query.toString()}&format=${format}`;
  }, [id, depth, aggregateAbove, context.base, context.language]);
  const failure = useCallback((code: string | undefined): string => {
    switch (code) {
      case 'TIMEOUT': return t('knowledge.diagramTooLong');
      case 'TOO_LARGE': return t('knowledge.diagramTooLarge');
      case 'BAD_INPUT': return t('knowledge.diagramBadRequest');
      default: return t('knowledge.diagramFailed');
    }
  }, [t]);
  const ask = useCallback(async (format: DiagramEngineId): Promise<void> => {
    if (format === 'archify') return; // The iframe loads this HTML document itself.
    const key = address(format);
    if (id === '' || answers[key] !== undefined) return;
    const stop = new AbortController();
    stops.current.add(stop);
    const timer = setTimeout(() => { stop.abort(); }, 15000);
    try {
      const answer = await withSpan('net.fetch', { 'http.method': 'GET', 'http.url': key }, async (span) => {
        const held = await fetch(key, { signal: stop.signal });
        span.setAttribute('http.status', held.status);
        return held;
      });
      if (!answer.ok) {
        // The server's own words stay data: the place and the cause it names are what a reader can act on, and the
        // sentence around them is the interface's (madarch-64o5.134).
        const said = (await answer.json().catch(() => ({}))) as { code?: string; message?: unknown };
        const place = typeof said.message === 'string' ? said.message : '';
        setAnswers((held) => ({ ...held, [key]: { failed: failure(said.code), ...(place === '' ? {} : { place }) } }));
        return;
      }
      const body = (await answer.json()) as Record<string, unknown>;
      setAnswers((held) => ({ ...held, [key]: body as unknown as LikeC4Answer | MermaidAnswer }));
    } catch (error) {
      setAnswers((held) => ({ ...held, [key]: { failed: failure(error instanceof Error && error.name === 'AbortError' ? 'TIMEOUT' : undefined) } }));
    } finally {
      stops.current.delete(stop);
      clearTimeout(timer);
    }
  }, [address, answers, id, failure, t]);
  useEffect(() => () => {
    for (const stop of stops.current) stop.abort();
    stops.current.clear();
  }, []);
  useEffect(() => { void ask(engine.id); }, [engine, ask]);
  const held = answers[address(engine.id)];
  const failed = isFailure(held);
  const drawn = !failed && held !== undefined;
  // The archify page draws itself in its frame; the two JSON renderers answer the shell's states here.
  const status: DiagramStatus = engine.id === 'archify' ? 'ready' : drawn ? 'ready' : failed ? 'failed' : 'loading';
  const retry = (): void => {
    setAnswers((current) => { const next = { ...current }; delete next[address(engine.id)]; return next; });
    void ask(engine.id);
  };
  const render = (fullscreen: boolean, onDraw: () => void, onFailure: (message: string) => void): ReactElement | null => {
    if (engine.id === 'archify') {
      return <ArchifyPane src={`${address('archify')}${fullscreen ? '&present=1' : ''}`} root={root} base={context.base} open={context.open} onDraw={onDraw} onFailure={onFailure} />;
    }
    if (!drawn) return null;
    return engine.id === 'likec4'
      ? <LikeC4Pane onDraw={onDraw} onFailure={onFailure} answer={held as LikeC4Answer} open={(path) => { context.open(path); }} />
      : <MermaidPane onDraw={onDraw} onFailure={onFailure} answer={held as MermaidAnswer} open={(path) => { context.open(path); }} />;
  };
  // One picture, one place: the renderers are a choice inside the figure, not three tabs beside each other — the page's
  // own tabs stay for the page's sections (madarch-64o5.83). The same figure fills the window on a press, and Escape
  // closes it (madarch-64o5.134).
  return <DiagramShell
    engines={NEIGHBOURHOOD_ENGINES}
    engine={engine}
    onEngineChange={choose}
    renderKey={`${engine.id}:${address(engine.id)}`}
    status={status}
    title={context.titleStated === true ? undefined : titleIn(context.section.title, context.language)}
    failure={failed ? <Stack>
      <Alert variant="problem"><AlertDescription>{held.failed}</AlertDescription></Alert>
      {held.place === undefined ? null : <Metadata data-testid="diagram-failure-place">{held.place}</Metadata>}
      <InlineGroup><Button variant="default" size="sm" data-testid="diagram-retry" onClick={retry}>{t('knowledge.retry')}</Button></InlineGroup>
    </Stack> : undefined}
    render={render}
  />;
}

interface ProjectedDiagramAnswer {
  readonly state: 'ready' | 'empty' | 'disabled' | 'isolated' | 'failed';
  readonly isolatedCount?: number;
  readonly constraints: readonly DiagramConstraint[];
  readonly code?: 'TIMEOUT' | 'TOO_LARGE';
}

/** Mermaid's answer for one section: the server's ERD text, and the pages its table boxes open. */
interface ErdMermaidAnswer extends ProjectedDiagramAnswer {
  readonly format: 'mermaid';
  readonly source: string;
  readonly links: Readonly<Record<string, string>>;
}

function ProjectedDiagram({ context }: { readonly context: SectionContext }): ReactElement | null {
  const { t } = useTranslation();
  const [engine, choose] = useDiagramEngine(ERD_ENGINES);
  const [answer, setAnswer] = useState<ProjectedDiagramAnswer>();
  const [hideIsolated, setHideIsolated] = useState(false);
  const [isolatedCount, setIsolatedCount] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [pending, setPending] = useState(true);
  const [mermaid, setMermaid] = useState<ErdMermaidAnswer>();
  const [mermaidFailure, setMermaidFailure] = useState<string>();
  // The server's own words about where a picture failed stay data beside the sentence the interface gives it
  // (`diagram-failure-place`), never a replacement for the cause (ALX-2962, review minor).
  const [mermaidPlace, setMermaidPlace] = useState<string>();
  const [mermaidStage, setMermaidStage] = useState<'idle' | 'loading' | 'ready' | 'failed'>('idle');
  // One attempt's own number: a press on «Повторить» starts the next one, and an answer from an older attempt is dropped.
  const [mermaidTry, setMermaidTry] = useState(0);
  const mermaidRun = useRef(0);
  const lastMermaidAddress = useRef<string | undefined>(undefined);
  const followedConstraint = useRef<string | undefined>(undefined);
  const { recovery } = useConnection();
  const lastRecovery = useRef(recovery);
  const header = titleIn(context.section.title, context.language);
  // The page states a section's heading once (madarch-47vw.39): the diagram's own bar keeps it, and a collapsed section's
  // press states it instead. The frame and the dialog keep a word in the reader's language when the template names none.
  const shellTitle = context.titleStated === true ? undefined : header;
  const frameTitle = header ?? t('knowledge.diagramFallbackTitle');
  // A section that turns its picture off (`showDiagram: false`, decision 0036) still names the links of its tables; it
  // asks the server for them as data and draws no picture (ALX-2962, review finding 3).
  const disabled = context.section.params['showDiagram'] === false;
  const listTitle = titleIn(context.section.params['linkListTitle'] as LocalizedText | undefined, context.language);
  const emptyText = titleIn(context.section.params['emptyText'] as LocalizedText | undefined, context.language) ?? t('knowledge.diagramEmpty');
  const query = new URLSearchParams({ entity: context.subject ?? '', format: 'archify', section: context.section.id, lang: context.language });
  if (hideIsolated) query.set('hideIsolated', '1');
  if (context.role !== undefined) query.set('role', context.role);
  if (context.routeParams !== undefined) query.set('params', JSON.stringify(context.routeParams));
  const archifyQuery = new URLSearchParams(query);
  // The render URL changes without replacing the picture controls or restarting their loading state.
  if (context.diagramRevision !== undefined) archifyQuery.set('revision', context.diagramRevision);
  const mermaidQuery = new URLSearchParams(archifyQuery);
  mermaidQuery.set('format', 'mermaid');
  const mermaidAddress = `${context.base}/render/diagram?${mermaidQuery.toString()}`;
  // A cancelled iframe can stay on about:blank without a load event. The stream can restore the connection without
  // invalidating other reads, so retry the pending navigation on either kind of recovery.
  useEffect(() => {
    const recovered = recovery > lastRecovery.current;
    lastRecovery.current = recovery;
    if (!recovered) return;
    if (engine.id === 'archify' && pending) setAttempt(current => current + 1);
    if (engine.id === 'mermaid' && (mermaid === undefined || mermaidStage === 'failed')) setMermaidTry(current => current + 1);
  }, [recovery, pending, engine.id, mermaid, mermaidStage]);
  useEffect(() => {
    if ((engine.id !== 'mermaid' && !disabled) || (mermaid !== undefined && lastMermaidAddress.current === mermaidAddress)) return;
    const run = mermaidRun.current + 1;
    mermaidRun.current = run;
    const current = (): boolean => mermaidRun.current === run;
    if (mermaid === undefined) setMermaidStage('loading');
    setMermaidFailure(undefined);
    setMermaidPlace(undefined);
    let timer: ReturnType<typeof setTimeout> | undefined;
    // The read belongs to the picture: a page that leaves it, or asks for another engine, cancels it instead of leaving a
    // request open behind a surface nobody sees (ALX-3119).
    const stop = new AbortController();
    void (async () => {
      timer = setTimeout(() => { stop.abort(); }, 15000);
      try {
        const response = await withSpan('net.fetch', { 'http.method': 'GET', 'http.url': mermaidAddress }, async (span) => {
          const held = await fetch(mermaidAddress, { signal: stop.signal });
          span.setAttribute('http.status', held.status);
          return held;
        });
        if (!response.ok) {
          const said = (await response.json().catch(() => ({}))) as { code?: string; message?: unknown };
          if (!current() || mermaid !== undefined) return;
          const place = typeof said.message === 'string' ? said.message : '';
          setMermaidFailure(said.code === 'TIMEOUT' ? t('knowledge.diagramTooLong')
            : said.code === 'TOO_LARGE' ? t('knowledge.diagramTooLarge')
              : said.code === 'BAD_INPUT' ? t('knowledge.diagramBadRequest') : t('knowledge.diagramFailed'));
          setMermaidPlace(place === '' ? undefined : place);
          setMermaidStage('failed');
          return;
        }
        const body = (await response.json()) as ErdMermaidAnswer;
        if (!current()) return;
        lastMermaidAddress.current = mermaidAddress;
        setMermaid(body);
        if (body.isolatedCount !== undefined) setIsolatedCount(body.isolatedCount);
        setMermaidStage('ready');
      } catch (error) {
        if (!current() || mermaid !== undefined) return;
        setMermaidFailure(t(error instanceof Error && error.name === 'AbortError' ? 'knowledge.diagramTooLong' : 'knowledge.diagramFailed'));
        setMermaidStage('failed');
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    })();
    return () => { if (mermaidRun.current === run) mermaidRun.current = run + 1; stop.abort(); if (timer !== undefined) clearTimeout(timer); };
  }, [engine.id, disabled, mermaid, mermaidTry, mermaidAddress, t]);
  // The constraints the active renderer answered with: archify reports them from inside its page, Mermaid from its data.
  const shown = engine.id === 'archify' && !disabled ? answer : mermaid;
  useEffect(() => {
    if (shown === undefined) return;
    const id = new URLSearchParams(window.location.search).get('diagramLink');
    if (id !== null && followedConstraint.current !== id && shown.constraints.some(constraint => constraint.id === id)) {
      followedConstraint.current = id;
      const row = document.getElementById(id);
      row?.scrollIntoView({ block: 'center' });
      row?.focus({ preventScroll: true });
    }
  }, [shown]);
  const open: SectionContext['open'] = (href) => {
    const address = new URL(href, window.location.origin);
    const constraint = address.searchParams.get('diagramLink');
    if (constraint !== null && address.pathname === window.location.pathname) {
      const row = document.getElementById(constraint);
      if (row !== null) {
        row.scrollIntoView({ block: 'center' });
        row.focus({ preventScroll: true });
        return;
      }
    }
    context.open(href);
  };
  const status: DiagramStatus = engine.id === 'archify'
    ? pending ? 'loading'
      : answer === undefined ? 'failed'
        : answer.state === 'ready' ? 'ready' : answer.state === 'empty' ? 'empty' : 'failed'
    : mermaidStage === 'ready' && mermaid !== undefined
      ? (mermaid.state === 'ready' ? 'ready' : mermaid.state === 'empty' ? 'empty' : 'failed')
      : mermaidStage === 'failed' ? 'failed' : 'loading';
  const retry = (): void => {
    if (engine.id === 'archify') {
      setPending(true);
      setAnswer(undefined);
      setAttempt(attempt + 1);
      return;
    }
    setMermaid(undefined);
    setMermaidFailure(undefined);
    setMermaidPlace(undefined);
    setMermaidStage('idle');
    setMermaidTry(mermaidTry + 1);
  };
  const failed = engine.id === 'archify'
    ? answer !== undefined && answer.state === 'failed'
    : mermaidStage === 'failed';
  const failureText = engine.id === 'archify'
    ? t(answer?.code === 'TIMEOUT' ? 'knowledge.diagramTooLong' : answer?.code === 'TOO_LARGE' ? 'knowledge.diagramTooLarge' : 'knowledge.diagramFailed')
    : mermaidFailure ?? t('knowledge.diagramFailed');
  const render = (fullscreen: boolean, onDraw: () => void, onFailure: (message: string) => void): ReactElement | null => {
    if (engine.id === 'archify') {
      return <ArchifyPane key={attempt} src={`${context.base}/render/diagram?${archifyQuery}${fullscreen ? '&present=1' : ''}`} root={null} base={context.base} open={open}
        title={frameTitle} fitHeight={!fullscreen} hidden={pending || answer?.state !== 'ready'} onDraw={onDraw} onFailure={onFailure} onDocument={page => {
          const data = page?.getElementById('madarch-erd-data')?.textContent;
          try {
            if (!data) throw new Error();
            const received = JSON.parse(data) as ProjectedDiagramAnswer;
            setAnswer(received);
            if (received.isolatedCount !== undefined) setIsolatedCount(received.isolatedCount);
          } catch {
            setAnswer(previous => previous ?? { state: 'failed', constraints: [] });
          }
          setPending(false);
        }} />;
    }
    if (mermaid === undefined || mermaid.source === '') return null;
    return <MermaidPane erd onDraw={onDraw} onFailure={onFailure} answer={{ format: 'mermaid', source: mermaid.source }} links={mermaid.links} open={open} />;
  };
  const constraints = shown?.constraints ?? [];
  const list = shown !== undefined && listTitle !== undefined && (shown.state !== 'failed' || constraints.length > 0)
    ? <ConstraintList context={context} title={listTitle} constraints={constraints} /> : undefined;
  // The picture-less section draws the list alone: a renderer choice and «На весь экран» over an empty surface are a
  // control for a picture the page does not want (ALX-2962, review finding 3).
  if (disabled) return <Stack data-testid="projected-diagram">{list}</Stack>;
  if (shown?.state === 'isolated') return list ?? null;
  const filter = context.section.params['filterIsolated'] === true && isolatedCount > 0
    ? <Button size="sm" aria-pressed={hideIsolated} data-testid="diagram-hide-isolated" onClick={() => {
      mermaidRun.current += 1;
      setHideIsolated(!hideIsolated);
      setAttempt(current => current + 1);
      setPending(true);
      setAnswer(undefined);
      setMermaid(undefined);
      setMermaidStage('idle');
    }}>{t('knowledge.diagramHideIsolated', { count: isolatedCount })}</Button>
    : undefined;
  return <Stack data-testid="projected-diagram">
    <DiagramShell
      engines={ERD_ENGINES}
      engine={engine}
      onEngineChange={id => {
        if (id === 'archify' && engine.id !== 'archify') {
          setPending(true);
          setAnswer(undefined);
        }
        choose(id);
      }}
      renderKey={`${engine.id}:${query}:${engine.id === 'archify' ? attempt : mermaidTry}`}
      status={status}
      title={shellTitle}
      controls={filter}
      failure={failed ? <Stack>
        <Alert variant="problem"><AlertDescription>{failureText}</AlertDescription></Alert>
        {mermaidPlace === undefined || engine.id === 'archify' ? null : <Metadata data-testid="diagram-failure-place">{mermaidPlace}</Metadata>}
        <InlineGroup><Button variant="default" size="sm" data-testid="diagram-retry" onClick={retry}>{t('knowledge.retry')}</Button></InlineGroup>
      </Stack> : undefined}
      emptyText={hideIsolated ? t('knowledge.diagramNoLinks') : emptyText}
      render={render}
      below={list}
    />
  </Stack>;
}

function ConstraintList({ context, title, constraints }: {
  readonly context: SectionContext;
  readonly title: string;
  readonly constraints: readonly DiagramConstraint[];
}): ReactElement {
  const { t } = useTranslation();
  const repositoryKind = context.section.params['linkEvidenceRepositoryKind'];
  const end = (field: DiagramEndpoint): ReactElement => {
    const href = context.base + entityAddress(field.kind, field.id);
    return <TextLink href={href} {...follow(context.open, href)}>{field.label}</TextLink>;
  };
  const sources = (constraint: DiagramConstraint, compact = false) => {
    if (typeof repositoryKind !== 'string') return null;
    const evidence = new Map(constraint.pairs.filter(pair => pair.evidence != null).map(pair => [JSON.stringify(pair.evidence), pair]));
    return [...evidence].map(([key, pair]) => compact
      ? <RetainedSourceLink key={key} context={context} evidence={pair.evidence} trail={pair.sourceTrail} repositoryKind={repositoryKind} />
      : <RelationSource key={key} context={context} evidence={pair.evidence} entityId={pair.from.id} repositoryKind={repositoryKind} />);
  };
  const table = context.section.params['linkListLayout'] === 'table';
  return <Stack data-testid="diagram-constraints">
    <SectionTitle>{title}</SectionTitle>
    {constraints.length === 0 ? <Metadata>{t('knowledge.diagramNoLinks')}</Metadata> : table ? (
      <Table><TableHeader><TableRow>
        <TableHead>{t('knowledge.diagramLinks.direction')}</TableHead>
        <TableHead>{t('knowledge.diagramLinks.from')}</TableHead>
        <TableHead>{t('knowledge.diagramLinks.to')}</TableHead>
        <TableHead>{context.language.startsWith('ru') ? 'Ограничение' : 'Constraint'}</TableHead>
        <TableHead>{t('knowledge.diagramLinks.source')}</TableHead>
      </TableRow></TableHeader><TableBody>
        {constraints.map(constraint => <TableRow key={constraint.id} id={constraint.id} tabIndex={-1}>
          <TableCell>
            {constraint.direction === undefined ? null : t(`knowledge.diagramLinks.${constraint.direction}`)}
          </TableCell>
          <TableCell><Stack>{constraint.pairs.map((pair, index) => <Paragraph key={index}>{end(pair.from)}</Paragraph>)}</Stack></TableCell>
          <TableCell><Stack>{constraint.pairs.map((pair, index) => <Paragraph key={index}>{end(pair.to)}</Paragraph>)}</Stack></TableCell>
          <TableCell>{[constraint.label, constraint.onDelete === undefined ? undefined : `ON DELETE ${constraint.onDelete}`, constraint.onUpdate === undefined ? undefined : `ON UPDATE ${constraint.onUpdate}`].filter(Boolean).join(' · ') || '—'}</TableCell>
          <TableCell>{sources(constraint, true)}</TableCell>
        </TableRow>)}
      </TableBody></Table>
    ) : constraints.map(constraint => {
      const pairs = <Stack>
        {constraint.pairs.map((pair, index) => <InlineGroup key={index}>{end(pair.from)}{' → '}{end(pair.to)}</InlineGroup>)}
        {sources(constraint)}
      </Stack>;
      return <Stack key={constraint.id} id={constraint.id} tabIndex={-1}>
        {constraint.label === undefined ? pairs : <DefinitionList columns>
          <DefinitionTerm>{constraint.label}</DefinitionTerm><DefinitionValue>{pairs}</DefinitionValue>
        </DefinitionList>}
      </Stack>;
    })}
  </Stack>;
}
