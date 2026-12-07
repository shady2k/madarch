/**
 * The archify tab: the server's own interactive HTML page, embedded as it is. The page pans, zooms, opens a node's
 * passport and posts a press on a node to its parent; the app walks to the entity's page that press names.
 *
 * The frame is a document of its own, and the same origin as the page, so the kit's palette is painted into it directly
 * (madarch-47vw.15): the canvas, the labels and the edges come from the server's theme message, and every component type
 * keeps its own categorical fill and border here — archify draws a root and its neighbours as different types, and one
 * grey for all of them lost that difference.
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { DrawingSurface, EmbeddedFrame } from '../ui/drawing.js';
import { readDiagramTheme, type DiagramTheme } from '../diagram-theme.js';

const MAX_FITTED_FRAME_HEIGHT = 900;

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

/** Accept only entity pages within the product that owns this frame. */
export function archifyDestination(href: string, base: string, origin: string): string | undefined {
  if (!href.startsWith('/') || href.startsWith('//')) return undefined;
  try {
    const url = new URL(href, origin);
    if (url.origin !== origin || !url.pathname.startsWith(`${base}/e/`)) return undefined;
    const parts = url.pathname.slice(base.length + 3).split('/').map(decodeURIComponent);
    if (parts.length !== 2 || parts.some(part => part === '' || part === '.' || part === '..' ||
      part.includes('/') || part.includes('\\') || [...part].some(char => char.charCodeAt(0) < 32))) return undefined;
    return url.pathname + url.search;
  } catch {
    return undefined;
  }
}

export function ArchifyPane({ src, root, base = '', open, onDocument, onDraw, onFailure, hidden, fitHeight, title = 'archify' }: {
  readonly src: string;
  readonly root: HTMLElement | null;
  readonly base?: string;
  readonly open: (path: string) => void;
  readonly onDocument?: (page: Document | null) => void;
  readonly onDraw: () => void;
  readonly onFailure: (message: string) => void;
  readonly hidden?: boolean;
  readonly fitHeight?: boolean;
  readonly title?: string;
}): ReactElement {
  const { t } = useTranslation();
  const frame = useRef<HTMLIFrameElement | null>(null);
  const [height, setHeight] = useState<number>();
  const [loaded, setLoaded] = useState(false);
  const paint = (): void => { frame.current?.contentWindow?.postMessage({ madarch: 'theme', theme: readDiagramTheme() }, location.origin); };
  // The frame answers themed once it has applied the palette shared by all of its shapes.
  useLayoutEffect(() => {
    const listen = (event: MessageEvent): void => {
      if (event.source !== frame.current?.contentWindow || event.origin !== location.origin) return;
      const data = event.data as { madarch?: unknown; href?: unknown; height?: unknown } | null;
      if (data?.madarch === 'themed') {
        const page = frame.current?.contentDocument;
        if (page === null || page === undefined) return;
        for (const [name, value] of Object.entries(archifyLayerPaint(readDiagramTheme()))) page.documentElement.style.setProperty(name, value);
      } else if (data?.madarch === 'height' && fitHeight && typeof data.height === 'number' && Number.isSafeInteger(data.height) && data.height > 0) {
        setHeight(Math.min(data.height, MAX_FITTED_FRAME_HEIGHT));
      } else if (data?.madarch === 'open' && typeof data.href === 'string') {
        const address = archifyDestination(data.href, base, location.origin);
        if (address !== undefined) open(address);
      }
    };
    window.addEventListener('message', listen);
    return () => window.removeEventListener('message', listen);
  }, [base, fitHeight, open]);
  useLayoutEffect(() => {
    if (!loaded) return;
    if (fitHeight) {
      // The embedded ERD reports its fitted height after the document has laid out.
      if (height !== undefined) onDraw();
      return;
    }
    const picture = frame.current?.contentDocument?.querySelector('.diagram-container svg');
    const size = picture?.getBoundingClientRect();
    if (size !== undefined && size.width > 0 && size.height > 0) onDraw();
    else if (onDocument === undefined) onFailure(t('knowledge.diagramFailed'));
  }, [loaded, height, fitHeight, onDraw, onFailure, onDocument, t]);
  useEffect(() => {
    const scheme = window.matchMedia('(prefers-color-scheme: dark)');
    scheme.addEventListener('change', paint);
    return () => scheme.removeEventListener('change', paint);
  }, []);
  const pending = hidden || (fitHeight && height === undefined);
  return (
    <DrawingSurface variant={fitHeight ? 'erd-frame' : 'frame'} data-testid="archify-pane" data-hidden={pending || undefined} aria-hidden={pending || undefined}>
      <EmbeddedFrame ref={frame} diagram src={`${root === null ? '' : location.origin}${src}`} title={title}
        loading="eager" blockSize={height}
        onLoad={() => {
          paint();
          const page = frame.current?.contentDocument ?? null;
          if (page?.URL === 'about:blank') return;
          setLoaded(true);
          onDocument?.(page);
        }} />
    </DrawingSurface>
  );
}
