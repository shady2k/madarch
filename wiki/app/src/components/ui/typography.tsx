/** Shared reading-page structure and typography, themed by the wiki tokens. */
import { forwardRef, type HTMLAttributes, type FormHTMLAttributes, type LabelHTMLAttributes, type AnchorHTMLAttributes } from 'react';
import { cn } from '@/lib/utils.js';

export const PageSection = forwardRef<HTMLElement, HTMLAttributes<HTMLElement> & { unstyled?: boolean }>(function PageSection({ className, unstyled = false, ...props }, ref) {
  return <section ref={ref} className={unstyled ? undefined : cn('min-w-0', className)} {...props} />;
});
export function PageHeader({ className, ...props }: HTMLAttributes<HTMLElement>) {
  return <header className={cn('mb-6', className)} {...props} />;
}
export function PageTitle({ className, ...props }: HTMLAttributes<HTMLHeadingElement>) {
  return <h1 className={cn('text-title', className)} {...props} />;
}
/** A page's title with the path it stands at under it: the title is the file's name, the path its quiet line. */
export function PageHeading({ path, children, className, ...props }: HTMLAttributes<HTMLDivElement> & { readonly path?: string }) {
  return <div className={cn('page-heading', className)} {...props}>{children}{path === undefined ? null : <Metadata className="page-path" data-testid="page-path">{path}</Metadata>}</div>;
}
export function SectionTitle({ className, ...props }: HTMLAttributes<HTMLHeadingElement>) {
  return <h2 className={cn('text-h2', className)} {...props} />;
}
export function Paragraph({ className, variant, ...props }: HTMLAttributes<HTMLParagraphElement> & { variant?: 'dialog-note' | 'guide-intro' }) {
  return <p className={cn('text-body', variant === 'dialog-note' && 'm-0 mt-2 text-small text-muted', variant === 'guide-intro' && 'm-0 text-secondary', className)} {...props} />;
}
export function BulletList({ className, ...props }: HTMLAttributes<HTMLUListElement>) {
  return <ul className={cn('list-disc pl-6', className)} {...props} />;
}
/** A numbered list: the steps of an instruction, in the order the reader follows them. */
export function OrderedList({ className, compact = false, ...props }: HTMLAttributes<HTMLOListElement> & { compact?: boolean }) {
  return <ol className={cn('list-decimal pl-6', compact && 'm-0 grid gap-1', className)} {...props} />;
}
export function ListItem({ repository = false, className, ...props }: HTMLAttributes<HTMLLIElement> & { repository?: boolean }) { return <li className={repository || className ? cn(repository && 'flex flex-wrap items-center gap-2 border-b border-line py-2 last:border-b-0', className) : undefined} {...props} />; }
export function Metadata({ className, ...props }: HTMLAttributes<HTMLSpanElement>) {
  return <span className={cn('text-small text-muted', className)} {...props} />;
}
export function InlineGroup({ className, align = 'center', flush = false, ...props }: HTMLAttributes<HTMLDivElement> & { readonly align?: 'center' | 'baseline'; readonly flush?: boolean }) {
  return <div className={cn('mb-2 flex flex-wrap gap-2', align === 'baseline' ? 'items-baseline' : 'items-center', flush && 'mb-0', className)} {...props} />;
}
export const CodeFrame = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(function CodeFrame({ className, ...props }, ref) {
  return <div ref={ref} className={cn('source-view overflow-hidden rounded-[var(--radius-card)] border border-line', className)} {...props} />;
});
export function Preformatted(props: HTMLAttributes<HTMLPreElement>) { return <pre {...props} />; }

export function FileTitle(props: HTMLAttributes<HTMLHeadingElement>) {
  return <h1 className="break-all font-mono text-h2" {...props} />;
}

export function TextLink({ className, ...props }: AnchorHTMLAttributes<HTMLAnchorElement>) {
  return <a className={cn('text-ink underline decoration-current underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2', className)} {...props} />;
}

/** Shared semantic layout for reading pages and form fields. */
export const STACK_LAYOUT = { reading: 'reading', navigation: 'navigation', shell: 'shell' } as const;
export const INLINE_ALIGN = { baseline: 'baseline' } as const;
const stackLayouts = {
  // A command page's sections: one column, a gap between the cards.
  page: 'grid min-w-0 gap-4',
  guide: 'grid gap-5',
  guideIntro: 'grid gap-2',
  connection: 'flex flex-wrap items-center gap-x-3 gap-y-2',
  pageContent: 'transition-opacity',
  stalePageContent: 'opacity-60 transition-opacity',
  kitSwitches: 'flex flex-wrap items-center gap-3',
  kitProgress: 'grid w-80 max-w-full gap-3',
  kitMenu: 'w-56 rounded-lg border border-line bg-page p-1 text-ink shadow',
  kitMenuSelected: 'rounded bg-chrome px-2 py-1.5 text-small',
  kitMenuItem: 'px-2 py-1.5 text-small',
  kitDescription: 'mt-2',
  fill: 'grid min-w-0 gap-6 lg:grid-cols-[minmax(18rem,1fr)_minmax(0,2fr)]',
  graph: 'max-h-[32rem] overflow-auto',
  catalogue: 'grid min-w-0 items-start gap-6 wide:grid-cols-[minmax(0,1fr)_200px]',
  // The reading layout takes the work area's width; the prose inside it keeps a reading measure (madarch-64o5.99).
  reading: 'w-full',
  // A page whose parts stand one under another in a narrow column: a source view, its toolbar and its notes.
  text: 'grid gap-3',
  contents: 'contents',
  navigation: 'flex min-h-0 h-full w-full flex-col px-[14px] wide:px-[18px]',
  shell: 'shell flex h-dvh overflow-hidden bg-page text-ink [font-family:var(--font-sans)] text-body',
};
export function Stack({ layout, className, unstyled = false, ...props }: HTMLAttributes<HTMLDivElement> & { layout?: keyof typeof stackLayouts; unstyled?: boolean }) { return <div className={unstyled ? undefined : cn(layout && stackLayouts[layout], className)} {...props} />; }
export function Text({ muted = false, emphasis = false, secondary = false, className, ...props }: HTMLAttributes<HTMLSpanElement> & { muted?: boolean; emphasis?: boolean; secondary?: boolean }) { return <span className={muted || emphasis || secondary || className ? cn(muted && 'text-muted', emphasis && 'font-medium', secondary && 'text-small text-secondary', className) : undefined} {...props} />; }
export function PageArticle(props: HTMLAttributes<HTMLElement>) { return <article {...props} />; }
export function DefinitionList({ columns = false, className, ...props }: HTMLAttributes<HTMLDListElement> & { columns?: boolean }) {
  // Two columns where the width is there, one below: a long term or a path never widens a phone's page.
  return <dl className={cn(columns && 'm-0 grid grid-cols-1 gap-x-4 gap-y-1 text-small md:grid-cols-[max-content_minmax(0,1fr)]', className)} {...props} />;
}
export function DefinitionTerm(props: HTMLAttributes<HTMLElement>) { return <dt {...props} />; }
export function DefinitionValue(props: HTMLAttributes<HTMLElement>) { return <dd {...props} />; }
export function PlainList({ className, flush = false, ...props }: HTMLAttributes<HTMLUListElement> & { flush?: boolean }) { return <ul className={cn('ui-plain-list list-none', flush && 'm-0 list-none p-0', className)} {...props} />; }
export function SmallTitle(props: HTMLAttributes<HTMLHeadingElement>) { return <h3 {...props} />; }
export function Form({ className, ...props }: FormHTMLAttributes<HTMLFormElement>) { return <form className={cn('my-4 max-w-2xl space-y-4', className)} {...props} />; }
export function FieldLabel(props: LabelHTMLAttributes<HTMLLabelElement>) { return <label {...props} />; }

export function ContentsSidebar({ className, ...props }: HTMLAttributes<HTMLElement>) { return <aside className={cn('hidden wide:order-last wide:block wide:sticky wide:top-4 wide:max-h-[calc(100dvh-10rem)] wide:overflow-y-auto', className)} {...props} />; }
export function ClippedLabel({ className, ...props }: HTMLAttributes<HTMLSpanElement>) { return <span className={cn('min-w-0 max-w-[12rem] truncate', className)} {...props} />; }
