/**
 * The Mermaid tab: the server's flowchart source, drawn by Mermaid's own renderer in the browser. The theme is the kit's
 * palette of the current scheme (madarch-64o5.96), so nodes, labels, edges and their chips read in light and dark; the
 * source's `click` lines name each node's page, the drawn anchors are followed with the app's own navigation, and the
 * picture fits its box with zoom and pan.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../ui/button.js';
import { Metadata, Stack } from '../ui/typography.js';
import { DiagramScaled, DiagramZoomBar, DiagramZoomBox } from '../ui/drawing.js';
import { readDiagramTheme, type DiagramTheme } from '../diagram-theme.js';
import { fitScale, pans, zoomStep, type Size } from '../diagram-zoom.js';

/**
 * Mermaid's theme variables supply the common palette. Mermaid uses one background and border for ordinary flowchart
 * nodes. Server-generated kind classes assign the categorical colours.
 */
export function mermaidThemeVariables(theme: DiagramTheme): Record<string, string> {
  const fill = (at: number): string => theme.fills[at % theme.fills.length]!;
  const stroke = (at: number): string => theme.strokes[at % theme.strokes.length]!;
  return {
    background: theme.canvas,
    primaryColor: fill(0),
    primaryTextColor: theme.nodeText,
    primaryBorderColor: stroke(0),
    secondaryColor: fill(1),
    secondaryTextColor: theme.nodeText,
    secondaryBorderColor: stroke(1),
    tertiaryColor: fill(2),
    tertiaryTextColor: theme.nodeText,
    tertiaryBorderColor: stroke(2),
    mainBkg: fill(0),
    // The current ER shape renderer reads rowOdd/rowEven. The attribute variables also cover older Mermaid renderers.
    rowOdd: theme.canvas,
    rowEven: fill(0),
    attributeBackgroundColorOdd: theme.canvas,
    attributeBackgroundColorEven: fill(0),
    entityBorder: stroke(0),
    entityBkg: fill(0),
    nodeBorder: stroke(0),
    nodeTextColor: theme.nodeText,
    lineColor: theme.edge,
    textColor: theme.nodeText,
    titleColor: theme.nodeText,
    edgeLabelBackground: theme.edgeLabelBg,
    clusterBkg: fill(1),
    clusterBorder: stroke(1),
    fontFamily: 'var(--font-sans)',
    fontSize: '15px',
  };
}

function mermaidKindStyles(theme: DiagramTheme): string {
  return theme.fills.map((fill, slot) =>
    `g.node.madarch-kind-${String(slot)} .label-container { fill: ${fill} !important; stroke: ${theme.strokes[slot]!} !important; }`
  ).join('\n');
}

/** A rendered box's own token: the group id ends in the box's index (`-entity-<token>-<n>`). */
function tokenOf(held: string): string {
  const at = held.lastIndexOf('-');
  if (at < 0) return held;
  const index = held.slice(at + 1);
  if (index === '' || Number.isNaN(Number(index))) return held;
  for (const char of index) if (char < '0' || char > '9') return held;
  return held.slice(0, at);
}

/**
 * An ERD's entity boxes as links (ALX-2962): Mermaid's `erDiagram` has no `click` statement, so the box's label is
 * wrapped in the anchor its table's page names. The server writes each entity token into the box's own group id
 * (`<diagram>-entity-<token>-<n>`), which is how the box finds its page; a box the map does not name stays plain.
 */
export function linkErdEntities(svg: string, links: Readonly<Record<string, string>>): string {
  if (Object.keys(links).length === 0) return svg;
  // The picture is Mermaid's own SVG text, and an XML parser reads it as the markup it is: an HTML container would
  // read the same text by HTML's rules. A text the XML parser refuses (an HTML entity or an unclosed tag in a label)
  // answers the parser's own error document, so the picture is handed back untouched rather than replaced by that error
  // (ALX-2962, review finding 4).
  const parsed = new DOMParser().parseFromString(svg, 'image/svg+xml');
  if (parsed.querySelector('parsererror') !== null || parsed.documentElement.localName !== 'svg') return svg;
  const namespace = 'http://www.w3.org/2000/svg';
  for (const box of Array.from(parsed.documentElement.querySelectorAll('g[id*="-entity-"]'))) {
    const name = box.getAttribute('id') ?? '';
    const at = name.indexOf('-entity-');
    if (at < 0) continue;
    const token = tokenOf(name.slice(at + '-entity-'.length));
    const href = links[token];
    if (href === undefined) continue;
    const label = box.querySelector('text');
    if (label === null || label.closest('a') !== null) continue;
    const anchor = parsed.createElementNS(namespace, 'a');
    anchor.setAttribute('href', href);
    anchor.setAttribute('target', '_top');
    anchor.setAttribute('data-madarch-link', '');
    anchor.setAttribute('aria-label', label.textContent ?? token);
    label.parentNode?.insertBefore(anchor, label);
    anchor.append(label);
  }
  return new XMLSerializer().serializeToString(parsed.documentElement);
}

/** The scheme on screen, so a picture drawn in one scheme is drawn again in the other. */
function useScheme(): 'light' | 'dark' {
  const [scheme, setScheme] = useState<'light' | 'dark'>(() => (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));
  useEffect(() => {
    const query = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (): void => setScheme(query.matches ? 'dark' : 'light');
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);
  return scheme;
}

/** What the pane draws: the server's Mermaid text, and the rest of the answer it may have come with. */
export interface MermaidPicture {
  readonly source: string;
  readonly format?: string;
  readonly entity?: unknown;
  readonly depth?: number;
  readonly folded?: number;
  readonly truncated?: boolean;
}

export function MermaidPane({ answer, open, links, erd = false, onDraw, onFailure }: { readonly answer: MermaidPicture | undefined; readonly open: (path: string) => void; readonly links?: Readonly<Record<string, string>>; readonly erd?: boolean; readonly onDraw?: () => void; readonly onFailure?: (message: string) => void }): ReactElement | null {
  const { t } = useTranslation();
  const holder = useRef<HTMLDivElement | null>(null);
  const [svg, setSvg] = useState<string | null>(null);
  const [size, setSize] = useState<Size | null>(null);
  const [box, setBox] = useState<Size>({ width: 0, height: 0 });
  const [zoom, setZoom] = useState<number | null>(null);
  const [fit, setFit] = useState(1);
  // Mermaid hands back the handlers that attach its tooltips; without them a shortened label keeps no whole path.
  const bind = useRef<((element: Element) => void) | undefined>(undefined);

  const [failure, setFailure] = useState<string>();
  const scheme = useScheme();
  const source = answer?.source ?? '';
  useEffect(() => {
    if (source === '') return;
    let alive = true;
    void (async () => {
      try {
        const mermaid = (await import('mermaid')).default;
        const theme = readDiagramTheme();
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: 'loose',
          theme: 'base',
          // Labels as SVG text, not HTML in a foreignObject: an ERD box's name has to be wrapped in its page's anchor,
          // and Mermaid's HTML labels never are (ALX-2962). The flowchart already draws text this way.
          htmlLabels: false,
          themeVariables: mermaidThemeVariables(theme),
          themeCSS: mermaidKindStyles(theme),
          er: { useMaxWidth: false },
          flowchart: { curve: 'linear', useMaxWidth: false, htmlLabels: false },
        });
        const drawn = await mermaid.render(`diagram-${String(Math.random()).slice(2)}`, source);
        if (!alive) return;
        bind.current = drawn.bindFunctions === undefined ? undefined : (element: Element) => drawn.bindFunctions?.(element);
        setSvg(links === undefined ? drawn.svg : linkErdEntities(drawn.svg, links));
        setFailure(undefined);
      } catch (error) {
        if (alive) {
          const message = error instanceof Error ? error.message : String(error);
          if (onFailure === undefined) setFailure(message);
          else onFailure(message);
        }
      }
    })();
    return () => { alive = false; };
  }, [source, scheme, links, onFailure]);
  // A press on a node's anchor opens the entity's page through the app, never a full page load.
  useEffect(() => {
    const root = holder.current;
    if (root === null || svg === null) return;
    const follow = (event: MouseEvent): void => {
      const anchor = (event.target as Element | null)?.closest('a');
      // Mermaid writes the link as `xlink:href` in the SVG, so the plain attribute is often empty (madarch-64o5.98).
      const href = anchor?.getAttribute('href') || anchor?.getAttribute('xlink:href') || '';
      if (href === '' || event.metaKey || event.ctrlKey) return;
      event.preventDefault();
      open(href);
    };
    root.addEventListener('click', follow);
    return () => root.removeEventListener('click', follow);
  }, [svg, open]);
  // The natural size of the drawn picture, and the fit that shows it whole: a diagram fits its box by default.
  useLayoutEffect(() => {
    const frame = holder.current;
    if (frame === null || svg === null) return;
    // Mermaid's own tooltip and hover handlers go on the frame the picture was drawn into (madarch-64o5.96).
    bind.current?.(frame);
    const drawn = frame.querySelector('svg');
    const viewBox = drawn?.viewBox?.baseVal;
    const width = Number(drawn?.getAttribute('width')) || viewBox?.width || 0;
    const height = Number(drawn?.getAttribute('height')) || viewBox?.height || 0;
    if (width <= 0 || height <= 0) {
      onFailure?.(t('knowledge.diagramFailed'));
      return;
    }
    const picture = { width, height };
    setSize(picture);
    // The box's height is its cap (the frame scrolls past 72vh): a fit that reads only the width left a tall picture
    // standing out of its frame. It is never the box's own current height, which is the fitted picture's height — reading
    // that made every ResizeObserver pass shrink an already fitted picture.
    const capOf = (element: HTMLElement): number => {
      const max = getComputedStyle(element).maxHeight;
      if (max.endsWith('px')) return Number.parseFloat(max);
      if (max.endsWith('vh')) return Math.round(window.innerHeight * Number.parseFloat(max) / 100);
      return element.clientHeight;
    };
    const measure = (): void => {
      const held = { width: frame.clientWidth, height: capOf(frame) };
      setBox((current) => current.width === held.width && current.height === held.height ? current : held);
      const next = fitScale(picture, held);
      setFit((current) => current === next ? current : next);
    };
    measure();
    onDraw?.();
    const watcher = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    watcher?.observe(frame);
    return () => watcher?.disconnect();
  }, [svg, onDraw, onFailure, t]);
  const [fitRequested, setFitRequested] = useState(false);
  const scale = zoom ?? (erd && !fitRequested ? Math.max(0.75, fit) : fit);
  const canPan = size !== null && pans(size, scale, box);
  const step = useCallback((factor: number): void => setZoom(zoomStep(scale, factor)), [scale]);
  // Drag inside the box pans it, as a reader expects of a picture larger than its frame.
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  if (failure !== undefined) return <Metadata>{failure}</Metadata>;
  return svg === null ? onDraw === undefined ? <Metadata>{t('knowledge.loadingPicture')}</Metadata> : null : (
    <Stack unstyled data-testid="mermaid-pane-zoom">
      <DiagramZoomBar>
        <Button size="icon-sm" variant="default" aria-label={t('knowledge.diagramZoomOut')} onClick={() => step(1 / 1.25)} data-testid="diagram-zoom-out">{t('common.zoomOutSymbol')}</Button>
        <Button size="icon-sm" variant="default" aria-label={t('knowledge.diagramZoomIn')} onClick={() => step(1.25)} data-testid="diagram-zoom-in">{t('common.zoomInSymbol')}</Button>
        <Button size="sm" variant="default" onClick={() => { setFitRequested(true); setZoom(null); }} data-testid="diagram-zoom-fit">{t('knowledge.diagramFit')}</Button>
        {zoom === null && !erd ? null : <Metadata data-testid="diagram-zoom-level">{`${String(Math.round(scale * 100))}%`}</Metadata>}
      </DiagramZoomBar>
      <DiagramZoomBox
        ref={holder}
        pannable={canPan}
        mermaid
        data-testid="mermaid-pane"
        onPointerDown={(event) => { if (!canPan) return; const held = event.currentTarget; drag.current = { x: event.clientX, y: event.clientY, left: held.scrollLeft, top: held.scrollTop }; }}
        onPointerMove={(event) => { const held = drag.current; if (held === null) return; event.currentTarget.scrollLeft = held.left - (event.clientX - held.x); event.currentTarget.scrollTop = held.top - (event.clientY - held.y); }}
        onPointerUp={() => { drag.current = null; }}
        onPointerLeave={() => { drag.current = null; }}
      >
        <DiagramScaled zoom={scale} {...(size === null ? {} : { width: size.width })} html={svg} />
      </DiagramZoomBox>
    </Stack>
  );
}
