/**
 * A drawn picture in one viewport (madarch-47vw.18): the whole of it fitted to the box at both axes, a drag that moves it,
 * the buttons that scale it, and a wheel with Ctrl that zooms about the pointer's column. One box holds the picture — it
 * never scrolls inside a scroll — so a phone's page and a desktop column show the same picture, only at another scale.
 *
 * The arithmetic is the app's own (`fitScale`, `zoomStep`, `pans`), so a picture's fit is the one the diagram test holds:
 * the smallest of the two axes, never an enlargement, and a pan only when the picture stands larger than its box.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactElement, type ReactNode } from 'react';
import { Button } from './button.js';
import { DiagramZoomBar } from './drawing.js';
import { fitScale, pans, zoomStep, type Size } from '../diagram-zoom.js';

/** Where the picture stands in its box: its scale and the box's top-left corner in the picture's own units. */
interface View {
  readonly scale: number;
  readonly x: number;
  readonly y: number;
}

export interface DiagramViewportProps {
  /** The picture's own size in diagram units, which the fit reads. */
  readonly content: Size;
  /** The box's height; the width is the page's own. */
  readonly height?: number;
  readonly label: string;
  readonly labels: { readonly zoomOut: string; readonly zoomIn: string; readonly fit: string };
  /** The controls that stand beside the zoom buttons in the bar. */
  readonly toolbar?: ReactNode;
  readonly testId?: string;
  readonly children: ReactNode;
}

/** The picture shown whole and centred: the fit that reads both axes. */
export function fittedView(content: Size, box: Size): View {
  const scale = fitScale(content, box);
  return {
    scale,
    x: content.width <= 0 ? 0 : (box.width - content.width * scale) / 2,
    y: content.height <= 0 ? 0 : (box.height - content.height * scale) / 2,
  };
}

export function DiagramViewport({ content, height = 420, label, labels, toolbar, testId, children }: DiagramViewportProps): ReactElement {
  const frame = useRef<HTMLDivElement | null>(null);
  const [box, setBox] = useState<Size>({ width: 0, height: 0 });
  const [user, setUser] = useState<View | null>(null);
  const [held, setHeld] = useState<string>('');
  const signature = `${String(content.width)}x${String(content.height)}@${String(box.width)}x${String(box.height)}`;
  // A picture or a box that changed is shown whole again: the reader's own scale was about the picture it was taken of.
  if (held !== signature) {
    setHeld(signature);
    if (user !== null) setUser(null);
  }
  const fitted = useMemo(() => fittedView(content, box), [content, box]);
  const view = user ?? fitted;
  useEffect(() => {
    const element = frame.current;
    if (element === null) return;
    const measure = (): void => {
      const next = { width: element.clientWidth, height: element.clientHeight };
      setBox((current) => (current.width === next.width && current.height === next.height ? current : next));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const zoom = useCallback((factor: number, cx?: number, cy?: number): void => {
    setUser((current) => {
      const scale = zoomStep((current ?? fitted).scale, factor);
      const base = current ?? fitted;
      const [ax, ay] = [cx ?? box.width / 2, cy ?? box.height / 2];
      const k = base.scale === 0 ? 1 : scale / base.scale;
      return { scale, x: ax - (ax - base.x) * k, y: ay - (ay - base.y) * k };
    });
  }, [fitted, box.width, box.height]);
  const drag = useRef<{ x: number; y: number; view: View } | null>(null);
  const movable = pans(content, view.scale, box);
  return (
    <div data-testid={testId ?? 'diagram-viewport'}>
      <DiagramZoomBar role="toolbar" aria-label={label}>
        {toolbar}
        <Button size="icon-sm" variant="default" aria-label={labels.zoomOut} onClick={() => { zoom(1 / 1.25); }} data-testid="diagram-zoom-out">−</Button>
        <Button size="icon-sm" variant="default" aria-label={labels.zoomIn} onClick={() => { zoom(1.25); }} data-testid="diagram-zoom-in">+</Button>
        <Button size="sm" variant="default" onClick={() => { setUser(null); }} data-testid="diagram-zoom-fit">{labels.fit}</Button>
      </DiagramZoomBar>
      <div
        ref={frame}
        className="dg-viewport"
        style={{ height }}
        data-scale={view.scale.toFixed(3)}
        onPointerDown={(event: ReactPointerEvent<HTMLDivElement>) => {
          if (!movable || event.button !== 0) return;
          drag.current = { x: event.clientX, y: event.clientY, view };
        }}
        onPointerMove={(event: ReactPointerEvent<HTMLDivElement>) => {
          const start = drag.current;
          if (start === null) return;
          setUser({ scale: start.view.scale, x: start.view.x + (event.clientX - start.x), y: start.view.y + (event.clientY - start.y) });
        }}
        onPointerUp={() => { drag.current = null; }}
        onPointerCancel={() => { drag.current = null; }}
        onPointerLeave={() => { drag.current = null; }}
        onWheel={(event) => {
          if (!event.ctrlKey && !event.metaKey) return;
          event.preventDefault();
          const bounds = frame.current?.getBoundingClientRect();
          zoom(event.deltaY < 0 ? 1.12 : 1 / 1.12, event.clientX - (bounds?.left ?? 0), event.clientY - (bounds?.top ?? 0));
        }}
      >
        <svg className="dg-svg" width="100%" height="100%" role="group" aria-label={label}>
          <g transform={`translate(${view.x.toFixed(2)} ${view.y.toFixed(2)}) scale(${String(view.scale)})`}>{children}</g>
        </svg>
      </div>
    </div>
  );
}
