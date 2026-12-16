/**
 * The one shell every diagram in the wiki draws in (ALX-2962): the renderer choice, the picture's frame, «На весь экран»
 * and the states a picture passes through — loading, empty, failed with «Повторить» — live here once, so a new kind of
 * diagram brings its engines and its drawing and never loses the controls the wiki already had. A view names the
 * engines it can draw (its first engine is its default) and the shell keeps the reader's choice when that view supports
 * it, falling back to the default instead of asking a renderer for a picture it cannot draw.
 */
import { Fragment, useCallback, useLayoutEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Maximize2, Minimize2 } from 'lucide-react';
import { Button } from './ui/button.js';
import { SectionTitle, Stack } from './ui/typography.js';
import { SegmentedChoice } from './ui/segmented-choice.js';
import { Dialog, DialogBody, DialogContent, DialogHeader, DialogTitle } from './ui/dialog.js';
import { DiagramFrame, DiagramLoader, DiagramSheet, DiagramState, DiagramToolbar, DiagramToolbarControls, DrawingSurface } from './ui/drawing.js';

/** The renderers the wiki can draw with, in the order a diagram names them. */
export type DiagramEngineId = 'likec4' | 'mermaid' | 'archify';

export interface DiagramEngine {
  readonly id: DiagramEngineId;
  /** The name the reader sees on the renderer control: the project's own spelling (`archify` is lower case). */
  readonly label: string;
}

/** Where one picture stands: what the shell says about it and what it draws. */
export type DiagramStatus = 'loading' | 'ready' | 'empty' | 'failed';

export const RENDERER_CONTROL = {
  testId: 'diagram-renderer',
} as const;

/** The format the reader opened last, shared by every diagram kind of the wiki. */
const PREFERRED_KEY = 'madarch-wiki-diagram';

const isEngineId = (value: string): value is DiagramEngineId =>
  value === 'likec4' || value === 'mermaid' || value === 'archify';

function startingEngine(engines: readonly DiagramEngine[]): DiagramEngine {
  const first = engines[0];
  if (first === undefined) throw new Error(`${import.meta.path}:1: a diagram shell is given at least one engine`);
  try {
    const held = window.localStorage.getItem(PREFERRED_KEY);
    if (held !== null && isEngineId(held)) {
      const chosen = engines.find(engine => engine.id === held);
      if (chosen !== undefined) return chosen;
    }
  } catch {
    // A browser that refuses storage keeps the view's own default.
  }
  return first;
}

/**
 * The renderer this view draws with: the reader's saved choice when this view has that engine, its first engine
 * otherwise. A choice is kept for the next diagram; a choice this view cannot draw is not forgotten.
 */
export function useDiagramEngine(engines: readonly DiagramEngine[]): [DiagramEngine, (id: string) => void] {
  const [engine, setEngine] = useState<DiagramEngine>(() => startingEngine(engines));
  const choose = useCallback((next: string) => {
    const held = engines.find(engine => engine.id === next);
    if (held === undefined) return;
    setEngine(held);
    try { window.localStorage.setItem(PREFERRED_KEY, held.id); } catch { /* without storage the choice lives on this page */ }
  }, [engines]);
  return [engine, choose];
}

type DrawPicture = (fullscreen: boolean, onDraw: () => void, onFailure: (message: string) => void) => ReactNode;

/** Only a completed picture determines the frame's height. The next picture lays out at the same width off the flow. */
function DiagramPicture({ fullscreen, render, renderKey, status, failure, emptyText, corner }: {
  readonly fullscreen: boolean;
  readonly render: DrawPicture;
  readonly renderKey: string;
  readonly status: DiagramStatus;
  readonly failure?: ReactNode;
  readonly emptyText?: string;
  readonly corner: ReactNode;
}): ReactElement {
  const { t } = useTranslation();
  const surface = useRef<HTMLDivElement>(null);
  const lastHeight = useRef<number | undefined>(undefined);
  const [drawing, setDrawing] = useState<{ key: string; ready?: true; failure?: string }>({ key: renderKey });
  if (drawing.key !== renderKey) setDrawing({ key: renderKey });
  const current = drawing.key === renderKey ? drawing : undefined;
  const onDraw = useCallback(() => setDrawing(previous =>
    previous.key !== renderKey || previous.ready ? previous : { key: renderKey, ready: true },
  ), [renderKey]);
  const onFailure = useCallback((message: string) => setDrawing(previous =>
    previous.key !== renderKey || previous.failure === message ? previous : { key: renderKey, failure: message },
  ), [renderKey]);
  const state = status === 'ready'
    ? current?.failure !== undefined ? 'failed' : current?.ready ? 'ready' : 'loading'
    : status;

  useLayoutEffect(() => {
    const picture = surface.current;
    if (state !== 'ready' || picture === null) return;
    const measure = (): void => {
      const height = picture.getBoundingClientRect().height;
      if (height > 0) lastHeight.current = height;
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
    observer?.observe(picture);
    return () => observer?.disconnect();
  }, [state, renderKey]);

  const loading = state === 'loading';
  return <DiagramFrame state={state} heldHeight={loading ? lastHeight.current : undefined}>
    <DrawingSurface ref={surface} data-testid="diagram-picture" data-pending={loading || undefined} aria-hidden={loading || undefined}>
      {state === 'ready' || loading ? <Fragment key={renderKey}>{render(fullscreen, onDraw, onFailure)}</Fragment> : null}
      {state === 'empty' && emptyText !== undefined ? <DiagramState role="status">{emptyText}</DiagramState> : null}
      {state === 'failed' ? failure ?? (current?.failure === undefined ? null : <DiagramState role="alert">{current.failure}</DiagramState>) : null}
    </DrawingSurface>
    {loading ? <DiagramLoader label={t('knowledge.loadingPicture')} /> : null}
    {corner}
  </DiagramFrame>;
}

/**
 * One diagram on the page: the renderer control on the shell's row, the picture in its frame with «Во весь экран» as an
 * icon in that frame's top-right corner, and the one place that says a picture is loading, empty or failed. The
 * full-screen dialog draws the same picture at the height its frame fills, and Escape closes it.
 *
 * The loader and fallback states live inside the same frame as the picture.
 */
export function DiagramShell({ engines, engine, onEngineChange, status, failure, emptyText, title, controls, render, renderKey, below }: {
  readonly engines: readonly DiagramEngine[];
  readonly engine: DiagramEngine;
  readonly onEngineChange: (id: string) => void;
  readonly status: DiagramStatus;
  /** The failure sentence and its «Повторить»: the view's own words, placed by the shell. */
  readonly failure?: ReactNode;
  readonly emptyText?: string;
  /** The dialog's title; the full-screen label stands when the view names none. */
  readonly title?: string;
  readonly controls?: ReactNode;
  /** The picture of the current engine; `fullscreen` is true inside the dialog, so a frame may fill it. */
  readonly render: DrawPicture;
  readonly renderKey: string;
  /** A view's own rows under the picture (a constraint list): the shell keeps them beside the frame, not inside it. */
  readonly below?: ReactNode;
}): ReactElement {
  const { t } = useTranslation();
  const [full, setFull] = useState(false);
  const fullscreenButton = useRef<HTMLButtonElement>(null);
  // The button in the frame's corner is the whole picture's own press: it opens the window and closes it again.
  const corner = (fullscreen: boolean): ReactElement => (
    <Button
      ref={fullscreen ? undefined : fullscreenButton}
      size="icon"
      variant="outline"
      data-testid="diagram-fullscreen"
      title={t(fullscreen ? 'knowledge.close' : 'knowledge.fullScreen')}
      aria-label={t(fullscreen ? 'knowledge.close' : 'knowledge.fullScreen')}
      aria-haspopup={fullscreen ? undefined : 'dialog'}
      onClick={() => { setFull(!fullscreen); }}
    >
      {fullscreen ? <Minimize2 aria-hidden="true" /> : <Maximize2 aria-hidden="true" />}
    </Button>
  );
  const picture = (fullscreen: boolean): ReactNode => (
    <DiagramPicture fullscreen={fullscreen} render={render} renderKey={renderKey} status={status}
      failure={failure} emptyText={emptyText} corner={corner(fullscreen)} />
  );
  return (
    <Stack>
      <DiagramSheet>
        <DiagramToolbar>
          {title === undefined ? null : <SectionTitle>{title}</SectionTitle>}
          <DiagramToolbarControls>
            {controls}
            <SegmentedChoice
              label={t('knowledge.diagramRenderer')}
              testId={RENDERER_CONTROL.testId}
              value={engine.id}
              options={engines.map(one => ({ value: one.id, label: one.label, testId: `diagram-renderer-${one.id}` }))}
              onChange={onEngineChange}
            />
          </DiagramToolbarControls>
        </DiagramToolbar>
        {full ? null : picture(false)}
      </DiagramSheet>
      <Dialog open={full} onOpenChange={setFull}>
        <DialogContent size="window" showCloseButton={false} aria-describedby={undefined} onCloseAutoFocus={(event) => {
          event.preventDefault();
          fullscreenButton.current?.focus();
        }}>
          <DialogHeader><DialogTitle>{title ?? t('knowledge.fullScreen')}</DialogTitle></DialogHeader>
          <DialogBody fill data-testid="diagram-fullscreen-body">{full ? picture(true) : null}</DialogBody>
        </DialogContent>
      </Dialog>
      {below}
    </Stack>
  );
}
