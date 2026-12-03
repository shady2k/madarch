/** Renderer-independent graphical surfaces. Data, layout and renderer binding stay with their callers. */
import { forwardRef, type AnchorHTMLAttributes, type HTMLAttributes, type IframeHTMLAttributes, type SVGProps } from 'react';
import { cn } from '@/lib/utils.js';
import { TextLink } from './typography.js';
import { SyntaxToken } from './syntax-token.js';

export const DrawingSurface = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement> & { width?: number | string; height?: number | string }>(function DrawingSurface({ width, height, style, ...props }, ref) {
  return <div ref={ref} style={{ width, height, ...style }} {...props} />;
});

/**
 * The look a drawn shape wears in a picture of entities and the links between them (madarch-47vw.18). A caller names what
 * a shape *is* — a box, a row inside one, an arrow — and the kit owns the class that draws it, so the appearance of every
 * such picture has one place and a page component names no CSS class of its own (decision 0033, the UI boundary).
 */
export type DrawingTone =
  | 'nodes' | 'edges' | 'entity' | 'plainEntity' | 'row' | 'head'
  | 'entityBox' | 'rowGround' | 'headGround' | 'labelGround'
  | 'entityLabel' | 'rowLabel' | 'rowMarks' | 'edgeLabel'
  | 'edge' | 'selfEdge' | 'arrow' | 'separator';

const DRAWING_TONES: Record<DrawingTone, string> = {
  nodes: 'dg-nodes',
  edges: 'dg-edges',
  entity: 'er-node',
  plainEntity: 'er-node er-plain',
  row: 'er-row',
  head: 'er-head',
  entityBox: 'dg-node',
  rowGround: 'er-row-bg',
  headGround: 'er-head-bg',
  labelGround: 'dg-labelbg',
  entityLabel: 'dg-label',
  rowLabel: 'er-row-label',
  rowMarks: 'er-row-marks',
  edgeLabel: 'dg-edgelabel',
  edge: 'dg-edge',
  selfEdge: 'dg-edge er-self',
  arrow: 'dg-headpath',
  separator: 'dg-sep',
};

const toneOf = (tone: DrawingTone | undefined, className: string | undefined): string | undefined =>
  cn(tone === undefined ? undefined : DRAWING_TONES[tone], className);
export function ColourSwatch({ background, ...props }: HTMLAttributes<HTMLSpanElement> & { background: string }) {
  return <span style={{ background }} {...props} />;
}
export const EmbeddedFrame = forwardRef<HTMLIFrameElement, IframeHTMLAttributes<HTMLIFrameElement>>(function EmbeddedFrame(props, ref) { return <iframe ref={ref} {...props} />; });
export function Drawing(props: SVGProps<SVGSVGElement>) { return <svg {...props} />; }
export const DrawingGroup = forwardRef<SVGGElement, SVGProps<SVGGElement> & { readonly tone?: DrawingTone }>(function DrawingGroup({ tone, className, ...props }, ref) {
  return <g ref={ref} className={toneOf(tone, className)} {...props} />;
});
/**
 * A part of a drawing that is a link of its own (madarch-47vw.18): an SVG anchor, so the box or row it draws carries a
 * real address — copied, opened in a tab, announced as a link — and the app's own navigation takes the press.
 */
export function DrawingLink({ tone, className, ...props }: SVGProps<SVGAElement> & { readonly tone?: DrawingTone }) {
  // React types an `<a>` as the page's own anchor whatever its place; inside a drawing it is the SVG anchor, which is the
  // element React makes of it under an `<svg>` parent — the address, the press and the keyboard stay the same.
  const held = { className: toneOf(tone, className), ...props } as unknown as AnchorHTMLAttributes<HTMLAnchorElement>;
  return <a {...held} />;
}
export function DrawingPath({ tone, className, ...props }: SVGProps<SVGPathElement> & { readonly tone?: DrawingTone }) {
  return <path className={toneOf(tone, className)} {...props} />;
}
export function DrawingRect({ tone, className, ...props }: SVGProps<SVGRectElement> & { readonly tone?: DrawingTone }) {
  return <rect className={toneOf(tone, className)} {...props} />;
}
export function DrawingText({ tone, className, ...props }: SVGProps<SVGTextElement> & { readonly tone?: DrawingTone }) {
  return <text className={toneOf(tone, className)} {...props} />;
}
/** A drawing's own definitions: the arrowheads and patterns its marks refer to by id. */
export function DrawingDefinitions(props: SVGProps<SVGDefsElement>) { return <defs {...props} />; }
export function DrawingMarker(props: SVGProps<SVGMarkerElement>) { return <marker {...props} />; }
/** An SVG element's tooltip — the whole text a shortened label stands for. */
export function DrawingTitle(props: HTMLAttributes<HTMLTitleElement>) { return <title {...props} />; }

/** One token of a highlighted line: its text, the colour the theme names and shiki's font-style bits. */
export interface SourceToken {
  readonly content: string;
  readonly color?: string;
  readonly fontStyle?: number;
}

/**
 * A file's source as a code host shows it: one row per line with its number, wrapped or scrolled, at the page's width.
 * A highlighted line is its tokens, each a `SyntaxToken` carrying the theme's colour.
 */
export const FileSource = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement> & { readonly lines: readonly (readonly SourceToken[])[]; readonly wrap: boolean; readonly startLine?: number }>(function FileSource({ lines, wrap, startLine = 1, className, ...props }, ref) {
  return (
    <div ref={ref} className={cn('file-source', wrap ? 'file-source-wrap' : 'file-source-nowrap', className)} {...props}>
      <ol className="file-source-lines">
        {lines.map((line, at) => (
          <li key={at} id={`L${at + startLine}`} className="file-source-line">
            <span className="file-source-number"><TextLink href={`#L${at + startLine}`}>{at + startLine}</TextLink></span>
            <span className="file-source-code">
              {line.length === 0 ? '\u00a0' : line.map((token, index) => (
                <SyntaxToken key={index} colors={token.color === undefined ? {} : { color: token.color }} fontStyle={token.fontStyle ?? 0}>{token.content}</SyntaxToken>
              ))}
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
});

/** A diagram's zoom bar: the controls that scale the picture, above its frame. */
export function DiagramZoomBar({ className, ...props }: HTMLAttributes<HTMLDivElement>) { return <div className={cn('dg-zoom-bar', className)} {...props} />; }

/** The frame a picture is drawn in: it fits the picture by default and scrolls at the reader's zoom. */
export const DiagramZoomBox = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement> & { readonly pannable?: boolean }>(function DiagramZoomBox({ pannable = false, className, ...props }, ref) {
  return <div ref={ref} className={cn('dg-frame-box dg-zoom-box', pannable && 'dg-pannable', className)} {...props} />;
});

/** A drawn picture at a scale, laid out at its own width so the frame scrolls it rather than shrinking its words. */
export function DiagramScaled({ zoom, width, html }: { readonly zoom: number; readonly width?: number; readonly html: string }) {
  return <div style={{ zoom, width }} dangerouslySetInnerHTML={{ __html: html }} />;
}
