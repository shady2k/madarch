/** Renderer-independent graphical surfaces. Data, layout and renderer binding stay with their callers. */
import { cloneElement, forwardRef, isValidElement, type HTMLAttributes, type IframeHTMLAttributes, type SVGProps } from 'react';
import { cn } from '@/lib/utils.js';
import { TextLink } from './typography.js';
import { SyntaxToken } from './syntax-token.js';

export const DrawingSurface = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement> & { width?: number | string; height?: number | string; variant?: 'likec4' | 'frame' | 'erd-frame' }>(function DrawingSurface({ width, height, style, variant, className, children, ...props }, ref) {
  if (variant === 'likec4' && isValidElement<{ className?: string }>(children)) return cloneElement(children, { className: cn(children.props.className, 'dg-likec4-view') });
  return <div ref={ref} style={{ width, height, ...style }} className={variant === 'frame' || variant === 'erd-frame' || className ? cn(variant && 'dg-frame-box', variant === 'erd-frame' && 'dg-erd-frame', className) : undefined} {...props}>{children}</div>;
});

export function ColourSwatch({ background, ...props }: HTMLAttributes<HTMLSpanElement> & { background: string }) {
  return <span style={{ background }} {...props} />;
}
export const EmbeddedFrame = forwardRef<HTMLIFrameElement, IframeHTMLAttributes<HTMLIFrameElement> & { readonly blockSize?: number; readonly diagram?: boolean }>(function EmbeddedFrame({ blockSize, style, diagram = false, className, ...props }, ref) {
  return <iframe ref={ref} style={blockSize === undefined ? style : { ...style, height: blockSize }} className={diagram || className ? cn(diagram && 'dg-iframe', className) : undefined} {...props} />;
});
export function Drawing(props: SVGProps<SVGSVGElement>) { return <svg {...props} />; }
export function DrawingGroup(props: SVGProps<SVGGElement>) { return <g {...props} />; }
export function DrawingPath(props: SVGProps<SVGPathElement>) { return <path {...props} />; }
export function DrawingRect(props: SVGProps<SVGRectElement>) { return <rect {...props} />; }
export function DrawingText(props: SVGProps<SVGTextElement>) { return <text {...props} />; }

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

/**
 * The frame a picture stands in and the corner its own control takes (ALX-3062): the frame is the positioning context, so
 * «Во весь экран» sits in the picture's top-right corner rather than in the row above it. It is the frame's own state
 * that says a picture is loading (ALX-3114): the frame stays where it was, keeps the last picture it drew, and while the
 * next one is drawn it is busy and no longer a surface the reader must watch for its own height.
 */
export function DiagramFrame({ state, children }: { readonly state?: 'loading' | 'ready' | 'empty' | 'failed'; readonly children: React.ReactNode }) {
  return <div className="diagram-frame" data-state={state} aria-busy={state === 'loading' ? true : undefined}>{children}</div>;
}

/** The row of a diagram's own controls at the shell's end: one height for every control of the row (ALX-3062). */
export function DiagramToolbarControls({ children }: { readonly children: React.ReactNode }) {
  return <div className="diagram-toolbar-controls">{children}</div>;
}

/** The one word a frame says when it has no picture to draw: centred and quiet, inside the frame's own room (ALX-3114). */
export function DiagramState({ children, ...props }: HTMLAttributes<HTMLParagraphElement>) {
  return <p className="diagram-state" {...props}>{children}</p>;
}

/**
 * The loader a frame shows while its next picture is drawn (ALX-3114): one mark over the picture the frame still holds, and
 * the words a reader who cannot see it hears instead. It takes no room of its own, so nothing moves while it stands.
 */
export function DiagramLoader({ label }: { readonly label: string }) {
  return (
    <div className="diagram-loader" role="status" data-testid="diagram-loading">
      <span className="diagram-loader-mark" aria-hidden="true" />
      <span className="ui-visually-hidden">{label}</span>
    </div>
  );
}

/** The frame a picture is drawn in: it fits the picture by default and scrolls at the reader's zoom. */
export const DiagramZoomBox = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement> & { readonly pannable?: boolean; readonly mermaid?: boolean }>(function DiagramZoomBox({ pannable = false, mermaid = false, className, ...props }, ref) {
  return <div ref={ref} className={cn('dg-frame-box dg-zoom-box', pannable && 'dg-pannable', mermaid && 'dg-mermaid', className)} {...props} />;
});

/** A drawn picture at a scale, laid out at its own width so the frame scrolls it rather than shrinking its words. */
export function DiagramScaled({ zoom, width, html }: { readonly zoom: number; readonly width?: number; readonly html: string }) {
  return <div style={{ zoom, width }} dangerouslySetInnerHTML={{ __html: html }} />;
}

export function DiagramToolbar({ children }: { readonly children: React.ReactNode }) {
  return <div className="diagram-toolbar">{children}</div>;
}
