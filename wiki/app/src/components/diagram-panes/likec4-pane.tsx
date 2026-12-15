/**
 * The LikeC4 tab: the server's computed view, rendered by LikeC4's own React runtime in the browser — pan, zoom, hover
 * highlight — with a press on a node walking to the entity's page the server named for it. No layout happens here: the
 * positions and the model are the server's answer.
 */
import { useEffect, useId, useRef, useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Stack } from '../ui/typography.js';
import { DrawingSurface } from '../ui/drawing.js';
import type { LikeC4Answer } from '../diagram-types.js';
import { linkOfNode } from '../diagram-links.js';
import { colorScheme, watchColorScheme } from '../../lib/color-scheme.js';
import { DIAGRAM_CATEGORY_TOKENS, DIAGRAM_TINT, DIAGRAM_TOKENS } from '../diagram-theme.js';

const MODEL_VIEW = {
  viewId: "index",
} as const;

/**
 * The palette overrides the LikeC4 runtime needs: its own blue canvas and black labels are replaced with the kit's
 * tokens, and each node's kind keeps its categorical colour (madarch-64o5.96, madarch-47vw.15). The tokens of the four
 * palette names are only the fallback — the pane sets every node's own fill, border and inks from the kinds the server's
 * view carries, so the sheet forces no grey on them.
 */
export const LIKE_C4_THEME_CSS = `/* Unlayered, so these win over the runtime's own tokens, which stand in @layer tokens: the canvas, the labels and the
   controls read from the kit's palette in both schemes (madarch-64o5.96). */
:host, :host > *, [data-mantine-color-scheme], [data-mantine-color-scheme="dark"], [data-mantine-color-scheme="light"] {
  --colors-diagram-background: var(--surface-page);
  --colors-diagram-background-pattern: var(--border-subtle);
  --colors-surface-canvas: var(--surface-page);
  --colors-surface-default: var(--surface-card);
  --colors-surface-sunken: var(--surface-soft);
  --colors-text: var(--text);
  --colors-text-default: var(--text);
  --colors-text-bright: var(--text);
  --colors-text-dimmed: var(--text-muted);
  --colors-text-heading: var(--text);
  --colors-text-display: var(--text);
  --colors-text-link: var(--link);
  --colors-border-default: var(--border);
  --colors-border-subtle: var(--border-subtle);
  --colors-border-outline: var(--border);
  --colors-border-strong: var(--text-muted);
}
.likec4-shadow-root, .likec4-root {
  --likec4-palette-fill: var(--surface-active);
  --likec4-palette-stroke: var(--border);
  --likec4-palette-hiContrast: var(--text);
  --likec4-palette-loContrast: var(--text-secondary);
  --likec4-palette-relation-stroke: var(--border);
  --likec4-palette-relation-label: var(--text);
  --likec4-palette-relation-label-bg: var(--surface-page);
}
.likec4-root [data-likec4-color] {
  --likec4-palette-hiContrast: var(--text) !important;
  --likec4-palette-loContrast: var(--text-secondary) !important;
}`;

/** A code-point comparison, so the palette's order is the same on every machine. */
function byCodePoint(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * Each element's kind, by the LikeC4 element id the server's laid-out view carries: the kinds are the server's own data,
 * so a node is coloured by what it is and not by where it happens to stand.
 */
export function likeC4Kinds(view: unknown): ReadonlyMap<string, string> {
  const nodes = (view as { views?: Record<string, { nodes?: readonly { id?: unknown; kind?: unknown }[] }> } | null)?.views?.['index']?.nodes ?? [];
  const kinds = new Map<string, string>();
  for (const node of nodes) {
    if (typeof node.id === 'string' && typeof node.kind === 'string' && node.kind !== '') kinds.set(node.id, node.kind);
  }
  return kinds;
}

/**
 * Each node's categorical slot, by element id, in code-point order of the kinds present in the view. The palette
 * repeats when a view contains more kinds than slots.
 */
export function likeC4KindSlots(view: unknown): ReadonlyMap<string, number> {
  const kinds = likeC4Kinds(view);
  const order = [...new Set(kinds.values())].sort(byCodePoint);
  const slots = new Map<string, number>();
  for (const [id, kind] of kinds) slots.set(id, order.indexOf(kind) % DIAGRAM_CATEGORY_TOKENS.length);
  return slots;
}

/** A CSS string literal's content: a quote or a backslash escaped, a line break as a space. */
function cssText(value: string): string {
  let text = '';
  for (const char of value) text += char === '"' || char === '\\' ? `\\${char}` : char === '\n' ? ' ' : char;
  return text;
}

/**
 * The shadow root's colour rules: every node takes its kind's categorical fill and border, and the page's own entity the
 * focus pair (madarch-47vw.15). Rules rather than inline styles, because the runtime mounts its nodes after this sheet is
 * written; and each fill is a mix of the kit's own tokens for the active scheme.
 */
export function likeC4PaintCss(view: unknown, focus: string, scheme: 'light' | 'dark' = 'light'): string {
  const tint = `.likec4-root { --dg-fill: ${String(DIAGRAM_TINT.fill[scheme])}%; --dg-stroke: ${String(DIAGRAM_TINT.stroke[scheme])}%; }`;
  const paint = (at: number): [string, string] => {
    const name = DIAGRAM_CATEGORY_TOKENS[at % DIAGRAM_CATEGORY_TOKENS.length]!;
    return [`color-mix(in srgb, var(${name}) var(--dg-fill), var(--surface-page))`, `color-mix(in srgb, var(${name}) var(--dg-stroke), var(--surface-page))`];
  };
  // React Flow identifies the wrapper. LikeC4 sets the palette on the nested colour-bearing element itself.
  const rule = (id: string, fill: string, stroke: string): string =>
    `.likec4-root [data-id="${cssText(id)}"] [data-likec4-color] { --likec4-palette-fill: ${fill} !important; --likec4-palette-stroke: ${stroke} !important; }`;
  const slots = likeC4KindSlots(view);
  const lines = [tint, ...[...slots.entries()].filter(([id]) => id !== focus).map(([id, at]) => rule(id, ...paint(at)))];
  if (focus !== '') lines.push(rule(focus, `var(${DIAGRAM_TOKENS.focusFill})`, `var(${DIAGRAM_TOKENS.focusBorder})`));
  return lines.join('\n');
}

/** One press on a LikeC4 node: the diagram event names the element, and the server's link map names the page. */
function NodeClicks({ links, open }: { readonly links: Readonly<Record<string, string>>; readonly open: (path: string) => void }): ReactElement {
  const [ready, setReady] = useState<ReactElement | null>(null);
  useEffect(() => {
    let alive = true;
    void (async () => {
      const { useDiagram, useOnDiagramEvent } = await import('likec4/react');
      if (!alive) return;
      function Clicks(): null {
        const diagram = useDiagram();
        void diagram;
        useOnDiagramEvent('nodeClick', ({ node }) => {
          const href = linkOfNode(links, node as { id?: unknown; modelRef?: unknown });
          if (href !== undefined) open(href);
        });
        return null;
      }
      setReady(<Clicks />);
    })();
    return () => { alive = false; };
  }, [links, open]);
  return ready ?? <></>;
}

export function LikeC4Pane({ answer, open, onDraw, onFailure }: { readonly answer: LikeC4Answer | undefined; readonly open: (path: string) => void; readonly onDraw: () => void; readonly onFailure: (message: string) => void }): ReactElement {
  const { t } = useTranslation();
  const [pane, setPane] = useState<ReactElement | null>(null);
  const themeId = useId();
  const openNode = useRef(open);
  openNode.current = open;
  useEffect(() => {
    if (answer === undefined) return;
    let alive = true;
    void (async () => {
      try {
        const [{ LikeC4Model }, { LikeC4ModelProvider, ReactLikeC4 }] = await Promise.all([import('likec4/model'), import('likec4/react')]);
        if (!alive) return;
        const model = LikeC4Model.create(answer.view as never);
        setPane(
          <LikeC4ModelProvider likec4model={model}>
            <DrawingSurface variant="likec4"><ReactLikeC4 viewId={MODEL_VIEW.viewId} pannable zoomable controls fitViewPadding={12}>
              <NodeClicks links={answer.links ?? {}} open={path => openNode.current(path)} />
            </ReactLikeC4></DrawingSurface>
          </LikeC4ModelProvider>,
        );
      } catch (error) {
        if (alive) onFailure(error instanceof Error ? error.message : String(error));
      }
    })();
    return () => { alive = false; };
  }, [answer, onFailure]);
  useEffect(() => {
    const wrapper = document.getElementById(themeId);
    const host = wrapper?.querySelector('.dg-likec4-view') as HTMLElement | null;
    const root = host?.shadowRoot;
    if (root === undefined || root === null) return;
    let style = root.querySelector<HTMLStyleElement>('style[data-madarch-likec4-theme]');
    if (style === null) {
      style = document.createElement('style');
      style.dataset['madarchLikec4Theme'] = 'true';
      style.textContent = LIKE_C4_THEME_CSS;
      root.append(style);
    }
    // Every node's colour is a rule in the shadow root, not an inline style: the runtime mounts its nodes when it draws,
    // and a rule reaches one that appears after this effect (madarch-47vw.15).
    let colours = root.querySelector<HTMLStyleElement>('style[data-madarch-likec4-colours]');
    if (colours === null) {
      colours = document.createElement('style');
      colours.dataset['madarchLikec4Colours'] = 'true';
      root.append(colours);
    }
    const sheet = colours;
    const paint = (): void => { sheet.textContent = likeC4PaintCss(answer?.view, answer?.root ?? '', colorScheme()); };
    paint();
    // A node whose shown name is its last segment carries the whole path as its hover text (madarch-64o5.96).
    for (const [id, title] of Object.entries(answer?.titles ?? {})) {
      root.querySelector<HTMLElement>(`[data-id="${id}"]`)?.setAttribute('title', title);
    }
    return watchColorScheme(paint);
  }, [pane, themeId, answer]);

  useEffect(() => {
    if (pane === null) return;
    const began = performance.now();
    let request = 0;
    const measure = (): void => {
      const flow = document.getElementById(themeId)?.querySelector('.dg-likec4-view')?.shadowRoot;
      // React Flow mounts its nodes before it measures them and fits the viewport.
      const node = flow?.querySelector<HTMLElement>('.react-flow__node');
      const size = node?.getBoundingClientRect();
      if (node !== null && node !== undefined && size !== undefined && size.width > 0 && size.height > 0 && node.style.visibility !== 'hidden') {
        onDraw();
      } else if (performance.now() - began < 15000) {
        request = requestAnimationFrame(measure);
      } else {
        onFailure(t('knowledge.diagramTooLong'));
      }
    };
    request = requestAnimationFrame(measure);
    return () => cancelAnimationFrame(request);
  }, [onDraw, onFailure, pane, t, themeId]);

  return <Stack id={themeId} layout="contents">{pane}</Stack>;
}
