/** Shared reading-page structure and typography, themed by the wiki tokens. */
import { forwardRef, type HTMLAttributes, type FormHTMLAttributes, type LabelHTMLAttributes, type AnchorHTMLAttributes } from 'react';
import { cn } from '@/lib/utils.js';
import { gapClasses, paddingClasses, spaceClasses, type Space, type SpaceAround } from './spacing.js';

export const PageSection = forwardRef<HTMLElement, HTMLAttributes<HTMLElement> & { unstyled?: boolean }>(function PageSection({ className, unstyled = false, ...props }, ref) {
  return <section ref={ref} className={unstyled ? undefined : cn('min-w-0', className)} {...props} />;
});
export function PageHeader({ className, ...props }: HTMLAttributes<HTMLElement>) {
  return <header className={cn('mb-6', className)} {...props} />;
}
/** The page's title line: the title and the kind's badge on one baseline, 10px apart (ALX-3062). */
export function PageHeadline({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('page-headline', className)} {...props} />;
}
export function PageTitle({ className, ...props }: HTMLAttributes<HTMLHeadingElement>) {
  return <h1 className={cn('text-title [font-family:var(--font-serif)]', className)} {...props} />;
}
/** A page's title with the path it stands at under it: the title is the file's name, the path its quiet line. */
export function PageHeading({ path, children, className, ...props }: HTMLAttributes<HTMLDivElement> & { readonly path?: string }) {
  return <div className={cn('page-heading', className)} {...props}>{children}{path === undefined ? null : <Metadata className="page-path" data-testid="page-path">{path}</Metadata>}</div>;
}
/** A section's title; it may shrink in its row (`narrow`) and name a group the way the reader's own list does (`capitalize`). */
export function SectionTitle({ narrow = false, capitalize = false, className, ...props }: HTMLAttributes<HTMLHeadingElement> & { narrow?: boolean; capitalize?: boolean }) {
  return <h2 className={cn('text-h2 [font-family:var(--font-serif)]', narrow && 'min-w-0', capitalize && 'first-letter:uppercase', className)} {...props} />;
}
/**
 * A paragraph of a page's own text: its tone (`secondary` for an introduction, `muted` for a quiet note), its size, the
 * room around it, and whether its words may break anywhere.
 */
export function Paragraph({ tone, small = false, space, wrap, className, ...props }: HTMLAttributes<HTMLParagraphElement> & {
  readonly tone?: 'secondary' | 'muted';
  readonly small?: boolean;
  readonly space?: SpaceAround;
  readonly wrap?: 'anywhere';
}) {
  return <p className={cn('text-body', small && 'text-small', tone === 'secondary' && 'text-secondary', tone === 'muted' && 'text-muted', wrap === 'anywhere' && 'wrap-anywhere', spaceClasses(space), className)} {...props} />;
}
export function BulletList({ className, ...props }: HTMLAttributes<HTMLUListElement>) {
  return <ul className={cn('list-disc pl-6', className)} {...props} />;
}
/** A numbered list: the steps of an instruction, in the order the reader follows them. */
export function OrderedList({ className, compact = false, ...props }: HTMLAttributes<HTMLOListElement> & { compact?: boolean }) {
  return <ol className={cn('list-decimal pl-6', compact && 'm-0 grid gap-1', className)} {...props} />;
}
/**
 * One line of a list. `divided` draws the divider between rows and closes
 * the list without one under its last row, `trailing` keeps that divider, and `card` makes the row a box of its own.
 */
export function ListItem({ variant, density, row = false, gap, small = false, muted = false, space, className, ...props }: HTMLAttributes<HTMLLIElement> & {
  readonly variant?: 'divided' | 'trailing' | 'card';
  readonly density?: 'tight' | 'normal' | 'roomy';
  readonly row?: boolean;
  readonly gap?: Space;
  readonly small?: boolean;
  readonly muted?: boolean;
  readonly space?: SpaceAround;
}) {
  const classes = cn(
    variant === 'divided' && 'border-b border-line last:border-b-0',
    variant === 'trailing' && 'border-b border-line',
    variant === 'card' && 'rounded-lg border border-line p-3',
    density === 'tight' && 'py-1.5',
    density === 'normal' && 'py-2',
    density === 'roomy' && 'py-3',
    row && 'flex flex-wrap items-center',
    gapClasses(gap),
    small && 'text-small',
    muted && 'text-muted',
    spaceClasses(space),
    className,
  );
  return <li className={classes === '' ? undefined : classes} {...props} />;
}
export function Metadata({ className, ...props }: HTMLAttributes<HTMLSpanElement>) {
  return <span className={cn('text-meta text-muted', className)} {...props} />;
}
/** One line of parts: badges, links and controls that stand side by side and wrap when the width runs out. */
export function InlineGroup({ align = 'center', flush = false, gap, gapX, gapY, space, className, ...props }: HTMLAttributes<HTMLDivElement> & {
  readonly align?: 'center' | 'baseline';
  readonly flush?: boolean;
  readonly gap?: Space;
  readonly gapX?: Space;
  readonly gapY?: Space;
  readonly space?: SpaceAround;
}) {
  return <div className={cn('flex flex-wrap', !flush && 'mb-2', gap === undefined && gapX === undefined && gapY === undefined && 'gap-2', gap === undefined && gapX !== undefined && gapY === undefined && 'gap-y-2', align === 'baseline' ? 'items-baseline' : 'items-center', gapClasses(gap, gapX, gapY), spaceClasses(space), className)} {...props} />;
}
export const CodeFrame = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(function CodeFrame({ className, ...props }, ref) {
  return <div ref={ref} className={cn('source-view overflow-hidden rounded-[var(--radius-card)] border border-line', className)} {...props} />;
});
export function Preformatted(props: HTMLAttributes<HTMLPreElement>) { return <pre {...props} />; }

export function FileTitle(props: HTMLAttributes<HTMLHeadingElement>) {
  return <h1 className="break-all font-mono text-h2" {...props} />;
}

export function TextLink({ emphasis = false, className, ...props }: AnchorHTMLAttributes<HTMLAnchorElement> & { emphasis?: boolean }) {
  return <a className={cn('text-ink underline decoration-current underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2', emphasis && 'font-medium', className)} {...props} />;
}

/** Where a stack lays its children on the cross axis. */
const STACK_ALIGN = { start: 'items-start', center: 'items-center', end: 'items-end', baseline: 'items-baseline' } as const;
/** Where a stack lays its children on the main axis. */
const STACK_JUSTIFY = { start: 'justify-start', center: 'justify-center', between: 'justify-between', end: 'justify-end' } as const;

/** Shared semantic layout for reading pages and form fields. */
export const STACK_LAYOUT = { reading: 'reading', navigation: 'navigation', shell: 'shell' } as const;
const stackLayouts = {
  // A command page's sections: one column, a gap between the cards.
  page: 'grid min-w-0 gap-4',
  metrics: 'mt-3 grid max-w-[var(--prose)] grid-cols-1 gap-3 min-[701px]:grid-cols-2',
  // A row of filters: as many fields beside each other as the width holds, two on a tablet and one on a phone.
  filters: 'grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-4',
  pageContent: 'transition-opacity',
  stalePageContent: 'opacity-60 transition-opacity',
  fill: 'grid min-w-0 gap-6 lg:grid-cols-[minmax(18rem,1fr)_minmax(0,2fr)]',
  graph: 'max-h-[32rem] overflow-auto',
  catalogue: 'grid min-w-0 items-start gap-6 wide:grid-cols-[minmax(0,1fr)_200px]',
  // The reading layout takes the work area's width; the prose inside it keeps a reading measure (madarch-64o5.99).
  reading: 'w-full',
  // A page whose parts stand one under another in a narrow column: a source view, its toolbar and its notes.
  text: 'grid gap-3',
  contents: 'contents',
  navigation: 'flex min-h-0 h-full w-full flex-col px-[14px] wide:px-[18px]',
  shell: 'shell flex h-dvh flex-col overflow-hidden bg-chrome text-ink [font-family:var(--font-sans)] text-body',
};
/**
 * A stack of parts: a column by default, a row or a grid when the page says so, with the space between them named on the
 * same scale as their margins. A stack may also take the free space of its row (`fill`), its row's width (`full`), or
 * stand at the foot of the scrolling page as its action bar (`stickyBottom`); a stack that opens a section of a page is
 * an anchor and keeps its landing place clear of the chrome (`anchor`).
 */
export function Stack({ layout, unstyled = false, row = false, grid = false, wrap = false, align, justify, gap, gapX, gapY, space, padding, shrinkable = false, full = false, fill = false, stickyBottom = false, anchor = false, separated = false, className, ...props }: HTMLAttributes<HTMLDivElement> & {
  readonly layout?: keyof typeof stackLayouts;
  readonly unstyled?: boolean;
  readonly row?: boolean;
  readonly grid?: boolean;
  readonly wrap?: boolean;
  readonly align?: keyof typeof STACK_ALIGN;
  readonly justify?: keyof typeof STACK_JUSTIFY;
  readonly gap?: Space;
  readonly gapX?: Space;
  readonly gapY?: Space;
  readonly space?: SpaceAround;
  readonly padding?: { readonly bottom?: Space };
  readonly shrinkable?: boolean;
  readonly full?: boolean;
  readonly fill?: boolean;
  readonly stickyBottom?: boolean;
  readonly anchor?: boolean;
  readonly separated?: boolean;
}) {
  if (unstyled) return <div {...props} />;
  return (
    <div
      className={cn(
        layout && stackLayouts[layout],
        row && 'flex',
        grid && 'grid',
        wrap && 'flex-wrap',
        align !== undefined && STACK_ALIGN[align],
        justify !== undefined && STACK_JUSTIFY[justify],
        gapClasses(gap, gapX, gapY),
        spaceClasses(space),
        paddingClasses(padding),
        shrinkable && 'min-w-0',
        full && 'w-full',
        fill && 'min-w-0 flex-1',
        stickyBottom && 'sticky bottom-0 z-10 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-page px-4 py-2 shadow-sm',
        anchor && 'scroll-mt-4',
        separated && 'mb-3 last:mb-0',
        className,
      )}
      {...props}
    />
  );
}
/** A run of text: its tone, its size (`small`), and how it stands in its row — a block of its own, a monospaced path, a
 * value that may break anywhere, or the part that takes the free width. */
export function Text({ muted = false, emphasis = false, secondary = false, small = false, block = false, mono = false, breakAll = false, breakWords = false, grow = false, shrinkable = false, fixed = false, tabular = false, pushed = false, space, className, ...props }: HTMLAttributes<HTMLSpanElement> & {
  readonly muted?: boolean;
  readonly emphasis?: boolean;
  /** Secondary text uses the small size as well as the secondary tone. */
  readonly secondary?: boolean;
  readonly small?: boolean;
  readonly block?: boolean;
  readonly mono?: boolean;
  readonly breakAll?: boolean;
  readonly breakWords?: boolean;
  readonly grow?: boolean;
  readonly shrinkable?: boolean;
  /** A value that keeps its width in its row instead of being squeezed by the words beside it. */
  readonly fixed?: boolean;
  /** Digits of one width, so a changing count does not move the words around it. */
  readonly tabular?: boolean;
  readonly pushed?: boolean;
  readonly space?: SpaceAround;
}) {
  const classes = cn(
    muted && 'text-muted',
    emphasis && 'font-medium',
    secondary && 'text-small text-secondary',
    small && 'text-small',
    block && 'block',
    mono && 'font-mono',
    breakAll && 'break-all',
    breakWords && 'break-words',
    grow && 'min-w-0 flex-1',
    shrinkable && 'min-w-0',
    fixed && 'shrink-0',
    tabular && 'tabular-nums',
    pushed && 'ml-auto',
    spaceClasses(space),
    className,
  );
  return <span className={classes === '' ? undefined : classes} {...props} />;
}
export function PageArticle(props: HTMLAttributes<HTMLElement>) { return <article {...props} />; }
export function DefinitionList({ columns = false, ruled = false, className, ...props }: HTMLAttributes<HTMLDListElement> & { columns?: boolean; ruled?: boolean }) {
  // Two columns where the width is there, one below: a long term or a path never widens a phone's page. The term and its
  // value share one baseline, and the facts take the body's own size (ALX-3062).
  return <dl className={cn(columns && 'm-0 grid grid-cols-1 gap-x-4 text-body md:grid-cols-[max-content_minmax(0,1fr)]', columns && !ruled && 'gap-y-1', ruled && 'ui-definition-list-ruled border-t border-[var(--border-subtle)]', className)} {...props} />;
}
/**
 * A facts row that is one block of its own instead of a term column and a value column (ALX-3062): a warning is the strip
 * itself, across the whole width of the facts, with its label inside it and no empty column beside it. Outside a grid the
 * wrapper holds an ordinary term and value as before.
 */
export function DefinitionRow({ warning = false, className, ...props }: HTMLAttributes<HTMLDivElement> & { readonly warning?: boolean }) {
  return <div className={cn(warning ? 'fact-warning' : 'ui-definition-row', className)} {...props} />;
}
export function DefinitionTerm(props: HTMLAttributes<HTMLElement>) { return <dt {...props} />; }
export function DefinitionValue(props: HTMLAttributes<HTMLElement>) { return <dd {...props} />; }
/** A list without markers; `grid` lays its rows out as a grid with the named gap between them. */
export function PlainList({ flush = false, grid = false, gap, space, className, ...props }: HTMLAttributes<HTMLUListElement> & {
  readonly flush?: boolean;
  readonly grid?: boolean;
  readonly gap?: Space;
  readonly space?: SpaceAround;
}) {
  return <ul className={cn('ui-plain-list list-none', flush && 'm-0 p-0', grid && 'grid', gapClasses(gap), spaceClasses(space), className)} {...props} />;
}
/** A heading inside a section: the name of a group a page lists under a section title. */
export function SmallTitle({ small = false, emphasis = false, className, ...props }: HTMLAttributes<HTMLHeadingElement> & { small?: boolean; emphasis?: boolean }) {
  return <h3 className={cn('[font-family:var(--font-serif)]', small && 'text-small', emphasis && 'font-medium', className)} {...props} />;
}
export function Form({ dialog = false, className, ...props }: FormHTMLAttributes<HTMLFormElement> & { readonly dialog?: boolean }) {
  return <form className={cn(dialog ? 'flex min-h-0 flex-1 flex-col gap-0' : 'my-4 max-w-2xl space-y-4', className)} {...props} />;
}
/** A field's label: above its control (`stacked`), beside it (`inline`), or a block of its own; it may be pushed to the end
 * of its row (`pushed`) and read in the quiet tone of a secondary field. */
export function FieldLabel({ stacked = false, inline = false, block = false, small = false, muted = false, emphasis = false, pushed = false, space, className, ...props }: LabelHTMLAttributes<HTMLLabelElement> & {
  readonly stacked?: boolean;
  readonly inline?: boolean;
  readonly block?: boolean;
  readonly small?: boolean;
  readonly muted?: boolean;
  readonly emphasis?: boolean;
  readonly pushed?: boolean;
  readonly space?: SpaceAround;
}) {
  const classes = cn(
    stacked && 'grid gap-1',
    inline && 'flex items-center gap-2',
    block && 'block',
    small && 'text-small',
    muted && 'text-muted',
    emphasis && 'font-medium',
    pushed && 'ml-auto',
    spaceClasses(space),
    className,
  );
  return <label className={classes === '' ? undefined : classes} {...props} />;
}

export function ContentsSidebar({ className, ...props }: HTMLAttributes<HTMLElement>) { return <aside className={cn('hidden wide:order-last wide:block wide:sticky wide:top-4 wide:max-h-[calc(100dvh-10rem)] wide:overflow-y-auto', className)} {...props} />; }
export function ClippedLabel({ className, ...props }: HTMLAttributes<HTMLSpanElement>) { return <span className={cn('min-w-0 max-w-[12rem] truncate', className)} {...props} />; }
