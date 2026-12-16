/** Viewport shell: fixed chrome, independently scrolling navigation and page. */
import { forwardRef, type ReactNode, type HTMLAttributes, type ButtonHTMLAttributes, type AnchorHTMLAttributes } from 'react';
import type { LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils.js';
import { SheetContent } from './sheet.js';
import { Skeleton } from './skeleton.js';
import type { ComponentProps } from 'react';
import { Button, type ButtonProps } from './button.js';

export function ShellSidebar({ loading, ...props }: HTMLAttributes<HTMLElement> & { loading?: boolean }) { return <aside className={cn('app-nav hidden w-[240px] wide:w-[260px] shrink-0 bg-chrome md:flex', loading && 'flex-col gap-3 px-[14px] py-[18px] wide:px-[18px]')} {...props} />; }
export function ShellMain(props: HTMLAttributes<HTMLDivElement>) { return <div className="shell-main flex min-h-0 min-w-0 flex-1 flex-col" {...props} />; }
export function ShellFixed(props: HTMLAttributes<HTMLDivElement>) { return <div className="shell-fixed z-30 shrink-0" {...props} />; }
/** The work area: the row below the frame's fixed chrome holds the column that scrolls, and the frame's own marks over it. */
export function ShellRow(props: HTMLAttributes<HTMLDivElement>) { return <div className="shell-row relative flex min-h-0 flex-1 overflow-hidden" {...props} />; }
export const ShellScroll = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(function ShellScroll(props, ref) { return <div ref={ref} className="shell-scroll min-h-0 min-w-0 flex-1 overflow-auto" {...props} />; });
export function ShellDocument(props: HTMLAttributes<HTMLDivElement>) { return <div className="shell-document w-full" {...props} />; }
export function ShellContent(props: HTMLAttributes<HTMLElement>) { return <main {...props} />; }
export function ShellToolbar(props: HTMLAttributes<HTMLElement>) { return <header className="shell-toolbar bg-chrome text-ink" {...props} />; }
export function ShellActions(props: HTMLAttributes<HTMLSpanElement>) { return <span className="shell-actions" {...props} />; }
export function ShellBreadcrumb(props: HTMLAttributes<HTMLSpanElement>) { return <span className="shell-breadcrumb min-w-0 truncate text-small text-secondary" {...props} />; }
export function ShellBreadcrumbSeparator() { return <span aria-hidden="true" className="px-2 text-muted">/</span>; }
export function ShellTabs(props: HTMLAttributes<HTMLDivElement>) { return <div role="tablist" className="tab-bar flex min-h-[38px] shrink-0 items-end gap-1 overflow-x-auto border-b border-line bg-chrome px-3 pt-1.5 wide:px-[27px]" {...props} />; }
export function ShellTab({ active, ...props }: HTMLAttributes<HTMLDivElement> & { active: boolean }) { return <div className={cn('tab group flex min-w-28 items-center rounded-t-md border border-b-0', active ? 'border-line bg-page text-ink' : 'border-transparent text-secondary hover:bg-chrome')} {...props} />; }
export function ShellTabTrigger(props: ButtonHTMLAttributes<HTMLButtonElement>) { return <button type="button" role="tab" className="min-w-0 flex-1 cursor-pointer truncate bg-transparent px-3 py-1.5 text-left text-small text-inherit focus-visible:ring-2 focus-visible:ring-ink" {...props} />; }
export function ShellTabClose(props: ButtonHTMLAttributes<HTMLButtonElement>) { return <button type="button" className="mr-1 grid size-5 shrink-0 cursor-pointer place-items-center rounded-[var(--radius-row)] bg-transparent text-muted hover:bg-[var(--surface-active)] hover:text-ink focus-visible:ring-2 focus-visible:ring-ink" {...props} />; }
export function ShellMenuButton(props: ButtonProps) { return <Button variant="ghost" size="icon-sm" className="shell-menu md:!hidden" {...props} />; }
export function ShellIconLink(props: AnchorHTMLAttributes<HTMLAnchorElement>) { return <a className="inline-flex size-9 items-center justify-center rounded-[var(--radius-control)] text-secondary no-underline hover:bg-[var(--surface-hover)] hover:text-ink focus-visible:ring-2 focus-visible:ring-ink" {...props} />; }
export function ShellRoleButton(props: ButtonProps) { return <Button variant="ghost" size="content" className="gap-1.5 px-2" {...props} />; }
export function ShellRoleLabel(props: HTMLAttributes<HTMLSpanElement>) { return <span className="hidden text-small wide:inline" {...props} />; }
export function ShellError({ gate = false, ...props }: HTMLAttributes<HTMLDivElement> & { readonly gate?: boolean }) {
  return <div className={cn('grid min-h-dvh place-items-center p-6 text-ink [font-family:var(--font-sans)]', gate ? 'bg-[var(--surface-ground)] [&>main]:w-full [&>main]:max-w-md' : 'bg-page')} {...props} />;
}


export function ShellToolbarStart(props: HTMLAttributes<HTMLDivElement>) {
  return <div className="shell-toolbar-start" {...props} />;
}

export function ShellBrandLink(props: AnchorHTMLAttributes<HTMLAnchorElement>) {
  return (
    <a className="shell-brand" aria-label="madarch" {...props}>
      <strong>madarch</strong>
      <span aria-hidden="true">m·</span>
    </a>
  );
}

export function ShellCollapseButton(props: ButtonProps) {
  return <Button variant="ghost" size="icon" className="btn-collapse" {...props} />;
}

export function ShellProduct({ children }: { readonly children: ReactNode }) {
  return <><span className="shell-product-divider" aria-hidden="true">/</span><div className="shell-product">{children}</div></>;
}

export function ShellProductLink({ name, revision, revisionLabel, status, statusLabel, ...props }: AnchorHTMLAttributes<HTMLAnchorElement> & {
  readonly name: string;
  readonly revision?: string;
  readonly revisionLabel: string;
  readonly status: 'ready' | 'filling' | 'offline';
  readonly statusLabel: string;
}) {
  return (
    <a className="shell-product-link" {...props}>
      <span className="shell-product-status" data-status={status} role="img" aria-label={statusLabel} title={statusLabel} />
      <span className="shell-product-name" title={name}>{name}</span>
      {revision ? <code className="shell-product-revision" title={revisionLabel}>{revision.slice(0, 7)}</code> : null}
    </a>
  );
}

export const ShellSearchToggle = forwardRef<HTMLButtonElement, ButtonProps>(function ShellSearchToggle(props, ref) {
  return <Button ref={ref} variant="ghost" size="icon-sm" className="shell-search-toggle" {...props} />;
});

export const ShellProductMenuButton = forwardRef<HTMLButtonElement, ButtonProps>(function ShellProductMenuButton(props, ref) {
  return <Button ref={ref} variant="ghost" size="icon-sm" className="shell-product-menu" {...props} />;
});

export function ShellCompactAction({ icon: Icon, label, showIcon = false, ...props }: ButtonProps & { readonly icon: LucideIcon; readonly label: string; readonly showIcon?: boolean }) {
  return (
    <Button variant="default" size="default" className="shell-action-compact" title={label} {...props}>
      <Icon aria-hidden="true" size={16} className={showIcon ? undefined : "md:hidden"} />
      <span className="shell-action-label">{label}</span>
    </Button>
  );
}

export function ShellSearchHint(props: HTMLAttributes<HTMLElement>) {
  return <kbd className="shell-search-hint" aria-hidden="true" {...props} />;
}

export function ShellLanguageButton(props: ButtonProps) { return <Button variant="ghost" size="icon-sm" className="shell-language" {...props} />; }
export function ShellAnswersLink(props: AnchorHTMLAttributes<HTMLAnchorElement>) { return <a className="answers-waiting no-underline" {...props} />; }
export function ShellAnswersWords(props: HTMLAttributes<HTMLSpanElement>) { return <span className="answers-waiting-words" {...props} />; }
export function ShellAnswersCount(props: HTMLAttributes<HTMLSpanElement>) { return <span className="answers-waiting-count" {...props} />; }
export function ShellNavigationLoading() { return <><Skeleton className="h-7 w-32" /><Skeleton className="h-9 w-full" />{[70, 55, 62, 48].map((width, index) => <Skeleton key={index} className="h-5" style={{ width: `${width}%` }} />)}</>; }
export function ShellToolbarLoading() { return <header className="shell-toolbar" />; }
export function ShellNavigationSheet(props: ComponentProps<typeof SheetContent>) { return <SheetContent className="app-nav w-[min(280px,_82vw)] bg-chrome px-[14px] py-3" {...props} />; }

/** Announces an update without taking room in the work area or moving focus. */
export function ShellUpdate({ count, label }: { readonly count: number; readonly label: string }) {
  return <span className="ui-visually-hidden" aria-live="polite">{count === 0 ? null : <span key={count}>{label}</span>}</span>;
}
