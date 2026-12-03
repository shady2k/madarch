/**
 * The entity-relations section (madarch-47vw.18): one generic block that draws entities with the rows they hold and the
 * directed links between them, from whatever question its template asked. It is the picture both the database page and a
 * table's own page draw — a database's tables with their columns and foreign keys, a table with its neighbours — and it
 * knows nothing of SQL: the parameters name the paths, and the rows name their entities.
 *
 * Three states are told apart and never merged: a picture still being laid out says so, an answer holding no entity says
 * so, and a layout that failed says why and offers the press again. A link whose end the answer does not hold, and a row
 * the graph names no entity for, are counted under the picture instead of vanishing: a smaller picture is never shown as
 * if it were the whole one. Arrow keys walk the boxes and Enter opens the box's page; a row opens its own page when the
 * graph names it.
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { titleIn } from '../../../../src/page-contract/index.js';
import { entityAddress } from '../address.js';
import { textWidth, truncate } from '../../../../vendor/diagrammatic/src/core/text.js';
import { Alert, AlertDescription } from './ui/alert.js';
import { Button } from './ui/button.js';
import { DiagramViewport } from './ui/diagram-viewport.js';
import { Drawing, DrawingDefinitions, DrawingGroup, DrawingMarker, DrawingPath, DrawingRect, DrawingText, DrawingTitle } from './ui/drawing.js';
import { Figure, FigureCaption } from './ui/figure.js';
import { Metadata, Stack } from './ui/typography.js';
import { relationsOf, type RelationNode } from './entity-relations-model.js';
import { curveOf, HEADER_H, labelAt, layoutRelations, neighbourOf, ROW_H, sizeOf, type Direction, type RelationLayout } from './entity-relations-layout.js';
import type { SectionContext } from './types.js';

/** Where the picture stands: nothing yet, the layout, or the reason it could not be made. */
type Laid = { readonly state: 'loading' } | { readonly state: 'ready'; readonly layout: RelationLayout } | { readonly state: 'failed'; readonly message: string };

const ARROWS: Readonly<Record<string, Direction>> = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' };

/** The title a node is announced by: its own words and the kind it is. */
function nameOf(node: RelationNode): string {
  return node.kind === '' ? node.label : `${node.label}, ${node.kind}`;
}

/**
 * @param layout the layout a case hands in; a page never passes one, and the picture uses ELK's own.
 */
export function EntityRelationsSection({ context, layout = layoutRelations }: { readonly context: SectionContext; readonly layout?: typeof layoutRelations }): ReactElement {
  const { t } = useTranslation();
  const model = useMemo(() => relationsOf(context.data, context.section.params), [context.data, context.section.params]);
  const nodes = useMemo(() => new Map(model.nodes.map((node) => [node.id, node])), [model]);
  const [attempt, setAttempt] = useState(0);
  const [laid, setLaid] = useState<Laid>({ state: 'loading' });
  const boxes = useRef(new Map<string, SVGGElement | null>());
  const markerId = `entity-relations-arrow-${context.section.id}`;
  useEffect(() => {
    if (model.nodes.length === 0) return;
    let alive = true;
    setLaid({ state: 'loading' });
    void layout(model).then(
      (made) => { if (alive) setLaid({ state: 'ready', layout: made }); },
      (error: unknown) => { if (alive) setLaid({ state: 'failed', message: error instanceof Error ? error.message : String(error) }); },
    );
    return () => { alive = false; };
  }, [model, attempt, layout]);
  const emptyText = titleIn(context.section.params['emptyText'] as Record<string, string> | undefined, context.language)
    ?? t('knowledge.entityRelations.empty');
  if (model.nodes.length === 0) return <Metadata data-testid="entity-relations-empty">{emptyText}</Metadata>;
  if (laid.state === 'loading') return <Metadata data-testid="entity-relations-loading">{t('knowledge.entityRelations.loading')}</Metadata>;
  if (laid.state === 'failed') {
    return (
      <Stack>
        <Alert variant="problem"><AlertDescription data-testid="entity-relations-failed">{t('knowledge.entityRelations.failed', { message: laid.message })}</AlertDescription></Alert>
        <Button size="sm" variant="default" data-testid="entity-relations-retry" onClick={() => { setAttempt((held) => held + 1); }}>{t('knowledge.retry')}</Button>
      </Stack>
    );
  }
  const placed = laid.layout;
  /** A press on a box or a row: the entity's own page, when the graph names one. */
  const follow = (kind: string, id: string): (() => void) | undefined =>
    kind === '' ? undefined : () => { context.open(entityAddress(kind, id)); };
  /** The arrow keys walk to the nearest box in that direction; a row hands them to the box it stands in. */
  const walk = (from: string) => (event: KeyboardEvent<SVGGElement>): void => {
    const direction = ARROWS[event.key];
    if (direction === undefined) return;
    const next = neighbourOf(placed.boxes, from, direction);
    if (next === undefined) return;
    event.preventDefault();
    boxes.current.get(next)?.focus();
  };
  const enter = (event: KeyboardEvent<SVGGElement>, open: (() => void) | undefined): void => {
    if (open === undefined || event.target !== event.currentTarget) return;
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    open();
  };
  const content = { width: Math.max(1, placed.width), height: Math.max(1, placed.height) };
  const missing = model.missing;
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
              <DrawingPath className="dg-headpath" d="M0,0 L8,4 L0,8 Z" />
            </DrawingMarker>
          </DrawingDefinitions>
          <DrawingGroup className="dg-edges" data-testid="entity-relations-edges">
            {model.edges.map((edge, at) => {
              const curve = curveOf(edge, placed, nodes);
              if (curve === undefined) return null;
              const words = edge.label === undefined ? undefined : labelAt(edge, placed, nodes);
              const self = edge.from.node === edge.to.node;
              return (
                <DrawingGroup key={`${String(at)}-${edge.from.node}-${edge.to.node}`} data-testid="entity-relations-edge">
                  <DrawingPath className={self ? 'dg-edge er-self' : 'dg-edge'} d={curve} markerEnd={`url(#${markerId})`} />
                  {edge.label === undefined || words === undefined ? null : (
                    <>
                      <DrawingRect className="dg-labelbg" x={words.x - textWidth(edge.label, 11) / 2 - 4} y={words.y - 16} width={textWidth(edge.label, 11) + 8} height={14} rx={2} />
                      <DrawingText className="dg-edgelabel" x={words.x} y={words.y - 5} textAnchor="middle">{edge.label}</DrawingText>
                    </>
                  )}
                </DrawingGroup>
              );
            })}
          </DrawingGroup>
          <DrawingGroup className="dg-nodes">
            {model.nodes.map((node) => {
              const box = placed.boxes.get(node.id);
              if (box === undefined) return null;
              const size = sizeOf(node);
              const open = follow(node.kind, node.id);
              return (
                <DrawingGroup
                  key={node.id}
                  ref={(element) => { if (element === null) boxes.current.delete(node.id); else boxes.current.set(node.id, element); }}
                  className={open === undefined ? 'er-node er-plain' : 'er-node'}
                  data-node={node.id}
                  data-testid="entity-relations-node"
                  transform={`translate(${String(box.x)} ${String(box.y)})`}
                  role={open === undefined ? undefined : 'link'}
                  tabIndex={0}
                  aria-label={nameOf(node)}
                  onClick={open}
                  onKeyDown={(event) => { enter(event, open); walk(node.id)(event); }}
                >
                  <DrawingRect className="dg-node" width={size.width} height={box.height} rx={8} />
                  <DrawingText className="dg-label" x={10} y={17}>{truncate(node.label, 13, size.width - 20)}</DrawingText>
                  <DrawingTitle>{nameOf(node)}</DrawingTitle>
                  {node.fields.map((field, at) => {
                    const top = HEADER_H + at * ROW_H;
                    const fieldOpen = follow(field.kind, field.id);
                    const marks = field.marks.join(' · ');
                    return (
                      <DrawingGroup
                        key={field.id}
                        className="er-row"
                        data-row={field.id}
                        data-testid="entity-relations-row"
                        role={fieldOpen === undefined ? undefined : 'link'}
                        tabIndex={fieldOpen === undefined ? undefined : 0}
                        aria-label={marks === '' ? field.label : `${field.label}, ${marks}`}
                        onClick={fieldOpen}
                        onKeyDown={(event) => {
                          enter(event, fieldOpen);
                          // A row that is no link of its own hands the arrow keys to the box it stands in.
                          walk(node.id)(event);
                        }}
                      >
                        <DrawingRect className="er-row-bg" x={3} y={top + 1} width={size.width - 6} height={ROW_H - 2} rx={3} />
                        <DrawingText className="er-row-label" x={10} y={top + 13}>{truncate(field.label, 12, Math.max(20, size.width - 20 - textWidth(marks, 10)))}</DrawingText>
                        {marks === '' ? null : <DrawingText className="er-row-marks" x={size.width - 10} y={top + 13} textAnchor="end">{marks}</DrawingText>}
                        <DrawingTitle>{marks === '' ? field.label : `${field.label} — ${marks}`}</DrawingTitle>
                      </DrawingGroup>
                    );
                  })}
                  {node.fields.length === 0 ? null : <DrawingPath className="dg-sep" d={`M0,${String(HEADER_H)} H${String(size.width)}`} />}
                </DrawingGroup>
              );
            })}
          </DrawingGroup>
        </DiagramViewport>
        <FigureCaption>
          <Metadata data-testid="entity-relations-hint">{t('knowledge.entityRelations.hint')}</Metadata>
          {missing.edges === 0 ? null : <Metadata data-testid="entity-relations-missing-edges">{t('knowledge.entityRelations.missingEdges', { count: missing.edges })}</Metadata>}
          {missing.rows === 0 ? null : <Metadata data-testid="entity-relations-missing-rows">{t('knowledge.entityRelations.missingRows', { count: missing.rows })}</Metadata>}
          {missing.pages === 0 ? null : <Metadata data-testid="entity-relations-missing-pages">{t('knowledge.entityRelations.missingPages', { count: missing.pages })}</Metadata>}
        </FigureCaption>
      </Figure>
    </Stack>
  );
}
