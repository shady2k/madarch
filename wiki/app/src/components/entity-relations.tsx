/**
 * The entity-relations section (madarch-47vw.18): one generic block that draws entities with the rows they hold and the
 * directed links between them, from whatever question its template asked. It is the picture both the database page and a
 * table's own page draw — a database's tables with their columns and foreign keys, a table with its neighbours — and it
 * knows nothing of SQL: the parameters name the paths, and the rows name their entities.
 *
 * Three states are told apart and never merged: a picture still being laid out says so, an answer holding no entity says
 * so, and a layout that failed says why and offers the press again. An answer whose lists were cut short and drew no box
 * at all says what it holds instead of reading as an empty graph. A link whose end the answer does not hold, and a row
 * the graph names no entity for, are counted under the picture instead of vanishing: a smaller picture is never shown as
 * if it were the whole one.
 *
 * Every box's title and every row is a link of its own with the entity's address, so a press opens one page and never
 * two, and a reader can copy the address or open it in a tab. Arrow keys walk the boxes and Enter opens the page of the
 * box or row the focus stands on.
 */
import { Fragment, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { titleIn } from '../../../../src/page-contract/index.js';
import { entityAddress } from '../address.js';
import { textWidth, truncate } from '../../../../vendor/diagrammatic/src/core/text.js';
import { Alert, AlertDescription } from './ui/alert.js';
import { Button } from './ui/button.js';
import { DiagramViewport } from './ui/diagram-viewport.js';
import { DrawingDefinitions, DrawingGroup, DrawingLink, DrawingMarker, DrawingPath, DrawingRect, DrawingText, DrawingTitle } from './ui/drawing.js';
import { Figure, FigureCaption } from './ui/figure.js';
import { DefinitionList, DefinitionTerm, DefinitionValue, InlineGroup, Metadata, SectionTitle, Stack, TextLink } from './ui/typography.js';
import { relationsOf, type RelationEdge, type RelationEnd, type RelationModel, type RelationNode } from './entity-relations-model.js';
import { HEADER_H, labelGround, layoutRelations, neighbourOf, pictureOf, ROW_H, sizeOf, type Direction, type RelationLayout } from './entity-relations-layout.js';
import { follow } from './relations.js';
import { RelationSource } from './source.js';
import type { SectionContext } from './types.js';

/** Where the picture stands: nothing yet, the layout of one model, or the reason that model could not be laid out. */
type Laid =
  | { readonly state: 'loading' }
  | { readonly state: 'ready'; readonly model: RelationModel; readonly layout: RelationLayout }
  | { readonly state: 'failed'; readonly model: RelationModel; readonly message: string };

interface ProjectionPage { readonly edges: readonly unknown[]; readonly pageInfo: { readonly hasNextPage: boolean; readonly endCursor: string | null } }
type ProjectionRead = { readonly data: unknown; readonly load: SectionContext['loadSection']; readonly attempt: number }
  & ({ readonly status: 'ready'; readonly rows: { readonly edges: readonly unknown[] } } | { readonly status: 'failed'; readonly message: string });

function projectionPage(value: unknown): ProjectionPage {
  const page = value as ProjectionPage | null | undefined;
  if (!Array.isArray(page?.edges) || typeof page.pageInfo?.hasNextPage !== 'boolean') throw new Error();
  return page;
}

/** Continue just this section and publish its rows together, after the last cursor. */
function useProjectionRead(context: SectionContext, attempt: number): ProjectionRead | undefined {
  const [result, setResult] = useState<ProjectionRead>();
  const { data, loadSection } = context;
  const { id, params } = context.section;
  const enabled = params['projection'] === true;
  useEffect(() => {
    if (!enabled) return;
    const abort = new AbortController();
    const stamp = { data, load: loadSection, attempt };
    const read = async (): Promise<void> => {
      const connection = attempt === 0 ? data : await loadSection?.(id, null, abort.signal);
      let page = projectionPage(connection);
      const edges = [...page.edges];
      const seen = new Set<string>();
      while (page.pageInfo.hasNextPage && !abort.signal.aborted) {
        const cursor = page.pageInfo.endCursor;
        if (typeof cursor !== 'string' || cursor === '' || seen.has(cursor) || loadSection === undefined) throw new Error();
        seen.add(cursor);
        page = projectionPage(await loadSection(id, cursor, abort.signal));
        for (const edge of page.edges) edges.push(edge);
      }
      if (!abort.signal.aborted) setResult({ ...stamp, status: 'ready', rows: { edges } });
    };
    void read().catch((error: unknown) => {
      if (!abort.signal.aborted) setResult({ ...stamp, status: 'failed', message: error instanceof Error ? error.message : '' });
    });
    return () => abort.abort();
  }, [enabled, data, loadSection, id, attempt]);
  return result?.data === data && result?.load === loadSection && result?.attempt === attempt ? result : undefined;
}

const ARROWS: Readonly<Record<string, Direction>> = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' };

/** The title a node is announced by: its own words and the kind it is. */
function nameOf(node: RelationNode): string {
  return node.kind === '' ? node.label : `${node.label}, ${node.kind}`;
}

function ProjectionLinkList({ model, title, context }: {
  readonly model: RelationModel; readonly title: string; readonly context: SectionContext;
}): ReactElement {
  const { t } = useTranslation();
  const entities = new Map<string, { readonly id: string; readonly label: string; readonly kind: string }>();
  const boxes = new Map(model.nodes.map(box => [box.id, box]));
  for (const box of model.nodes) for (const field of box.fields) entities.set(field.id, field);
  const groups = new Map<string, RelationEdge[]>();
  for (const link of model.edges) {
    const key = JSON.stringify([link.from.node, link.group ?? link.id]);
    const group = groups.get(key) ?? [];
    group.push(link);
    groups.set(key, group);
  }
  const end = (port: RelationEnd): ReactElement => {
    const box = boxes.get(port.node);
    const field = port.field === undefined ? box : entities.get(port.field);
    const label = port.field === undefined || box === undefined ? field?.label : `${box.label}.${field?.label ?? port.field}`;
    if (field === undefined || field.kind === '') return <>{label}</>;
    const href = context.base + entityAddress(field.kind, field.id);
    return <TextLink href={href} {...follow(context.open, href)}>{label}</TextLink>;
  };
  // A group the graph gave no words to stands as its rows alone: the list's own title already says what they are, and
  // "Unnamed relation" over them was a caption that named nothing (madarch-47vw.20). The rows, their order and the press
  // on their evidence are the same; only the missing word is gone.
  const rowsOf = (group: RelationEdge[]): ReactElement => {
    const first = group[0]!;
    const pin = JSON.stringify(first.evidence);
    const repositoryKind = context.section.params['linkEvidenceRepositoryKind'];
    return <Stack>{group.sort((a, b) => (a.position ?? Number.MAX_SAFE_INTEGER) - (b.position ?? Number.MAX_SAFE_INTEGER)).map((link, index) => (
      <InlineGroup key={link.id ?? index}>{end(link.from)}{' → '}{end(link.to)}</InlineGroup>
    ))}{pin === undefined || typeof repositoryKind !== 'string' || first.from.field === undefined
      || !group.every(link => JSON.stringify(link.evidence) === pin) ? null
      : <RelationSource key={pin} context={context} evidence={first.evidence} entityId={first.from.field} repositoryKind={repositoryKind} />}
    </Stack>;
  };
  const held = [...groups];
  const named = held.filter(([, group]) => group[0]?.label !== undefined);
  const unnamed = held.filter(([, group]) => group[0]?.label === undefined);
  return <Stack data-testid="entity-relations-link-list">
    <SectionTitle>{title}</SectionTitle>
    {groups.size === 0 ? <Metadata>{t('knowledge.entityRelations.noLinks')}</Metadata> : null}
    {named.length === 0 ? null : <DefinitionList columns>
      {named.map(([id, group]) => <Fragment key={id}>
        <DefinitionTerm>{group[0]!.label}</DefinitionTerm>
        <DefinitionValue>{rowsOf(group)}</DefinitionValue>
      </Fragment>)}
    </DefinitionList>}
    {unnamed.length === 0 ? null : <Stack data-testid="entity-relations-link-rows">
      {unnamed.map(([id, group]) => <Stack key={id}>{rowsOf(group)}</Stack>)}
    </Stack>}
  </Stack>;
}

/**
 * @param layout the layout a case hands in; a page never passes one, and the picture uses ELK's own.
 */
export function EntityRelationsSection({ context, layout = layoutRelations }: { readonly context: SectionContext; readonly layout?: typeof layoutRelations }): ReactElement {
  const { t } = useTranslation();
  const [retry, setRetry] = useState<{ readonly data: unknown; readonly attempt: number }>();
  const readAttempt = retry !== undefined && retry.data === context.data ? retry.attempt : 0;
  const read = useProjectionRead(context, readAttempt);
  const collecting = context.section.params['projection'] === true;
  const model = useMemo(() => relationsOf(collecting ? (read?.status === 'ready' ? read.rows : undefined) : context.data,
    context.section.params, context.language), [collecting, read, context.data, context.section.params, context.language]);
  const nodes = useMemo(() => new Map(model.nodes.map((node) => [node.id, node])), [model]);
  const [attempt, setAttempt] = useState(0);
  const [laid, setLaid] = useState<Laid>({ state: 'loading' });
  const boxes = useRef(new Map<string, SVGElement | null>());
  const markerId = `entity-relations-arrow-${context.section.id}`;
  useEffect(() => {
    if (model.nodes.length === 0) return;
    let alive = true;
    setLaid({ state: 'loading' });
    void layout(model).then(
      (made) => { if (alive) setLaid({ state: 'ready', model, layout: made }); },
      (error: unknown) => { if (alive) setLaid({ state: 'failed', model, message: error instanceof Error ? error.message : String(error) }); },
    );
    return () => { alive = false; };
  }, [model, attempt, layout]);
  // A layout is only ever drawn over the model it was made for: an answer that arrives while the previous picture is still
  // laid out shows the laying-out state for that frame, never the old boxes under the new answer.
  const shown: Laid = laid.state !== 'loading' && laid.model !== model ? { state: 'loading' } : laid;
  const emptyText = titleIn(context.section.params['emptyText'] as Record<string, string> | undefined, context.language)
    ?? t('knowledge.entityRelations.empty');
  const listTitle = titleIn(context.section.params['linkListTitle'] as Record<string, string> | undefined, context.language);
  const links = listTitle === undefined ? null : <ProjectionLinkList model={model} title={listTitle} context={context} />;
  if (collecting && read === undefined) return <Metadata data-testid="entity-relations-loading">{t('knowledge.entityRelations.reading')}</Metadata>;
  if (read?.status === 'failed') {
    return <Stack>
      <Alert variant="problem"><AlertDescription data-testid="entity-relations-failed">{read.message === ''
        ? t('knowledge.entityRelations.continuationUnavailable') : t('knowledge.entityRelations.failed', { message: read.message })}</AlertDescription></Alert>
      <Button size="sm" variant="default" data-testid="entity-relations-retry" onClick={() => {
        setRetry({ data: context.data, attempt: readAttempt + 1 });
      }}>{t('knowledge.retry')}</Button>
    </Stack>;
  }
  const missing = model.missing;
  const counters = (
    <>
      {missing.edges === 0 ? null : <Metadata data-testid="entity-relations-missing-edges">{t('knowledge.entityRelations.missingEdges', { count: missing.edges })}</Metadata>}
      {missing.rows === 0 ? null : <Metadata data-testid="entity-relations-missing-rows">{t('knowledge.entityRelations.missingRows', { count: missing.rows })}</Metadata>}
      {missing.pages === 0 ? null : <Metadata data-testid="entity-relations-missing-pages">{t('knowledge.entityRelations.missingPages', { count: missing.pages })}</Metadata>}
    </>
  );
  if (model.nodes.length === 0) {
    // An answer that holds no box says so; one whose lists were cut short and answered no box at all says what it holds,
    // so a first page of nothing is told apart from a graph with nothing in it.
    if (missing.edges + missing.rows + missing.pages === 0) return <Metadata data-testid="entity-relations-empty">{emptyText}</Metadata>;
    return (
      <Stack>
        <Metadata data-testid="entity-relations-nothing-drawn">{t('knowledge.entityRelations.nothingDrawn')}</Metadata>
        <FigureCaption>{counters}</FigureCaption>
      </Stack>
    );
  }
  if (shown.state === 'loading') return <Metadata data-testid="entity-relations-loading">{t('knowledge.entityRelations.loading')}</Metadata>;
  if (shown.state === 'failed') {
    return (
      <Stack>
        <Alert variant="problem"><AlertDescription data-testid="entity-relations-failed">{t('knowledge.entityRelations.failed', { message: shown.message })}</AlertDescription></Alert>
        <Button size="sm" variant="default" data-testid="entity-relations-retry" onClick={() => { setAttempt((held) => held + 1); }}>{t('knowledge.retry')}</Button>
        {links}
      </Stack>
    );
  }
  const placed = shown.layout;
  const picture = pictureOf(model, placed, nodes);
  /** A press on a box or a row: the entity's own page, when the graph names one. */
  const addressOf = (kind: string, id: string): string | undefined =>
    kind === '' ? undefined : context.base + entityAddress(kind, id);
  /** The arrow keys walk to the nearest box in that direction; a row hands them to the box it stands in. */
  const walk = (from: string) => (event: KeyboardEvent<SVGElement>): void => {
    const direction = ARROWS[event.key];
    if (direction === undefined) return;
    const next = neighbourOf(placed.boxes, from, direction);
    if (next === undefined) return;
    event.preventDefault();
    boxes.current.get(next)?.focus();
  };
  const enter = (event: KeyboardEvent<SVGElement>, address: string | undefined): void => {
    if (address === undefined) return;
    if (event.key !== 'Enter' && event.key !== ' ') return;
    // The press is the app's own walk: it never also activates the anchor the reader focused.
    event.preventDefault();
    context.open(address);
  };
  const content = { width: picture.width, height: picture.height };
  return (
    <Stack>
      <Figure>
        <DiagramViewport
          content={content}
          label={t('knowledge.entityRelations.label')}
          labels={{ zoomOut: t('knowledge.diagramZoomOut'), zoomIn: t('knowledge.diagramZoomIn'), fit: t('knowledge.diagramFit') }}
          testId="entity-relations"
        >
          <DrawingDefinitions>
            <DrawingMarker id={markerId} viewBox="0 0 8 8" refX={7} refY={4} markerWidth={7} markerHeight={7} orient="auto">
              <DrawingPath tone="arrow" d="M0,0 L8,4 L0,8 Z" />
            </DrawingMarker>
          </DrawingDefinitions>
          <DrawingGroup transform={`translate(${String(picture.offset.x)} ${String(picture.offset.y)})`}>
            <DrawingGroup tone="edges" data-testid="entity-relations-edges">
              {model.edges.map((edge, at) => {
                const drawn = picture.edges[at];
                if (drawn === undefined) return null;
                const words = edge.label === undefined ? undefined : drawn.label;
                return (
                  <DrawingGroup key={edge.id ?? `${String(at)}-${edge.from.node}-${edge.to.node}`} data-testid="entity-relations-edge">
                    <DrawingPath tone={drawn.self ? 'selfEdge' : 'edge'} d={drawn.d} markerEnd={`url(#${markerId})`} />
                    {edge.label === undefined || words === undefined ? null : (
                      <>
                        <DrawingRect tone="labelGround" {...labelGround(edge.label, words)} rx={2} />
                        <DrawingText tone="edgeLabel" x={words.x} y={words.y - 5} textAnchor="middle">{edge.label}</DrawingText>
                      </>
                    )}
                  </DrawingGroup>
                );
              })}
            </DrawingGroup>
            <DrawingGroup tone="nodes">
              {model.nodes.map((node) => {
                const box = placed.boxes.get(node.id);
                if (box === undefined) return null;
                const size = sizeOf(node);
                const address = addressOf(node.kind, node.id);
                const focusable = {
                  'data-node': node.id,
                  'data-testid': 'entity-relations-node',
                  'aria-label': nameOf(node),
                  ref: (element: SVGElement | null) => { if (element === null) boxes.current.delete(node.id); else boxes.current.set(node.id, element); },
                  onKeyDown: (event: KeyboardEvent<SVGElement>) => { enter(event, address); walk(node.id)(event); },
                };
                const head = (
                  <>
                    <DrawingRect tone="headGround" x={3} y={2} width={size.width - 6} height={HEADER_H - 4} rx={4} />
                    <DrawingText tone="entityLabel" x={10} y={17}>{truncate(node.label, 13, size.width - 20)}</DrawingText>
                    <DrawingTitle>{nameOf(node)}</DrawingTitle>
                  </>
                );
                return (
                  <DrawingGroup key={node.id} tone={address === undefined ? 'plainEntity' : 'entity'} transform={`translate(${String(box.x)} ${String(box.y)})`}>
                    <DrawingRect tone="entityBox" width={size.width} height={box.height} rx={8} />
                    {address === undefined
                      ? <DrawingGroup tone="head" role="group" tabIndex={0} {...focusable}>{head}</DrawingGroup>
                      : <DrawingLink tone="head" href={address} {...follow(context.open, address)} {...focusable}>{head}</DrawingLink>}
                    {node.fields.map((field, at) => {
                      const top = HEADER_H + at * ROW_H;
                      const fieldAddress = addressOf(field.kind, field.id);
                      const marks = field.marks.join(' · ');
                      const row = (
                        <>
                          <DrawingRect tone="rowGround" x={3} y={top + 1} width={size.width - 6} height={ROW_H - 2} rx={3} />
                          <DrawingText tone="rowLabel" x={10} y={top + 13}>{truncate(field.label, 12, Math.max(20, size.width - 20 - textWidth(marks, 10)))}</DrawingText>
                          {marks === '' ? null : <DrawingText tone="rowMarks" x={size.width - 10} y={top + 13} textAnchor="end">{marks}</DrawingText>}
                          <DrawingTitle>{marks === '' ? field.label : `${field.label} — ${marks}`}</DrawingTitle>
                        </>
                      );
                      // Arrow keys on a row still walk the boxes: the row hands them to the box it stands in. A row that
                      // is no link keeps them, so a picture of rows without pages is walked the same way.
                      const keys = (event: KeyboardEvent<SVGElement>): void => { enter(event, fieldAddress); walk(node.id)(event); };
                      return fieldAddress === undefined
                        ? <DrawingGroup key={field.id} tone="row" data-row={field.id} data-testid="entity-relations-row" tabIndex={0} aria-label={marks === '' ? field.label : `${field.label}, ${marks}`} onKeyDown={keys}>{row}</DrawingGroup>
                        : <DrawingLink key={field.id} tone="row" href={fieldAddress} {...follow(context.open, fieldAddress)} data-row={field.id} data-testid="entity-relations-row" aria-label={marks === '' ? field.label : `${field.label}, ${marks}`} onKeyDown={keys}>{row}</DrawingLink>;
                    })}
                    {node.fields.length === 0 ? null : <DrawingPath tone="separator" d={`M0,${String(HEADER_H)} H${String(size.width)}`} />}
                  </DrawingGroup>
                );
              })}
            </DrawingGroup>
          </DrawingGroup>
        </DiagramViewport>
        <FigureCaption>
          <Metadata data-testid="entity-relations-hint">{t('knowledge.entityRelations.hint')}</Metadata>
          {counters}
        </FigureCaption>
      </Figure>
      {links}
    </Stack>
  );
}
