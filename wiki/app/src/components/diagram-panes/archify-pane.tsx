/**
 * The archify tab: the server's own interactive HTML page, embedded as it is. The page pans, zooms, opens a node's
 * passport and posts a press on a node to its parent; the app walks to the entity's page that press names.
 *
 * The frame is a document of its own, and the same origin as the page, so the kit's palette is painted into it directly
 * (madarch-47vw.15): the canvas, the labels and the edges come from the server's theme message, and every component type
 * keeps its own categorical fill and border here — archify draws a root and its neighbours as different types, and one
 * grey for all of them lost that difference.
 */
import { useEffect, useRef, type ReactElement } from 'react';
import { DrawingSurface, EmbeddedFrame } from '../ui/drawing.js';
import { readDiagramTheme, type DiagramTheme } from '../diagram-theme.js';

const FRAME_OPTIONS = {
  loading: "lazy",
} as const;

/** The component types archify's page paints: its own names, seven of them in the palette's own order. */
export const ARCHIFY_LAYERS = [
  'frontend',
  'backend',
  'database',
  'cloud',
  'security',
  'messagebus',
  'external',
] as const;

/**
 * Each archify component type's fill and border, as the CSS variables its page reads: one categorical hue per type
 * (`--<type>-fill`, `--<type>-stroke`), so a backend node and a database node never read alike.
 */
export function archifyLayerPaint(theme: DiagramTheme): Readonly<Record<string, string>> {
  const paint: Record<string, string> = {};
  ARCHIFY_LAYERS.forEach((layer, at) => {
    paint[`--${layer}-fill`] = theme.fills[at % theme.fills.length]!;
    paint[`--${layer}-stroke`] = theme.strokes[at % theme.strokes.length]!;
  });
  return paint;
}

export function ArchifyPane({ src, root, open }: { readonly src: string; readonly root: HTMLElement | null; readonly open: (path: string) => void }): ReactElement {
  const frame = useRef<HTMLIFrameElement | null>(null);
  const paint = (): void => { frame.current?.contentWindow?.postMessage({ madarch: 'theme', theme: readDiagramTheme() }, '*'); };
  // The page paints its own component types from these variables, so the parent rewrites them after the frame's own theme
  // message has landed: the frame answers `themed` once it applied the message (madarch-47vw.15).
  useEffect(() => {
    const colours = (): void => {
      const page = frame.current?.contentDocument;
      if (page === null || page === undefined) return;
      const theme = readDiagramTheme();
      for (const [name, value] of Object.entries(archifyLayerPaint(theme))) page.documentElement.style.setProperty(name, value);
    };
    const listen = (event: MessageEvent): void => {
      if (event.source !== frame.current?.contentWindow) return;
      const data = event.data as { madarch?: unknown; href?: unknown } | null;
      if (data?.madarch === 'themed') {
        colours();
        return;
      }
      if (data?.madarch !== 'open' || typeof data.href !== 'string') return;
      open(data.href);
    };
    window.addEventListener('message', listen);
    return () => window.removeEventListener('message', listen);
  }, [open]);
  useEffect(() => {
    const scheme = window.matchMedia('(prefers-color-scheme: dark)');
    scheme.addEventListener('change', paint);
    return () => scheme.removeEventListener('change', paint);
  }, []);
  return (
    <DrawingSurface className="dg-frame-box" data-testid="archify-pane">
      <EmbeddedFrame ref={frame} className="dg-iframe" src={`${root === null ? '' : location.origin}${src}`} title="archify" loading={FRAME_OPTIONS.loading} onLoad={paint} />
    </DrawingSurface>
  );
}
