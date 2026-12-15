/** Shared product navigation controls and their visual hierarchy. */
import { forwardRef, type AnchorHTMLAttributes, type ButtonHTMLAttributes, type HTMLAttributes } from 'react';
import { ChevronRightIcon, type LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils.js';
import { Metadata, Text } from './typography.js';

export const NavigationLink = forwardRef<HTMLAnchorElement, AnchorHTMLAttributes<HTMLAnchorElement> & { icon: LucideIcon; active?: boolean; empty?: boolean; depth?: 0 | 1 | 2 }>(function NavigationLink({ icon: Icon, children, active, empty, depth = 0, className, ...props }, ref) {
  return <a ref={ref} aria-current={active ? 'page' : undefined} className={cn('nav-link my-px flex items-center gap-2.5 rounded-[var(--radius-row)] px-[10px] py-[9px] text-small no-underline transition-colors duration-150 motion-reduce:transition-none [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted', active ? 'nav-current bg-[var(--surface-active)] font-[550] text-ink' : 'text-secondary hover:bg-[var(--surface-hover)] hover:text-ink', empty && !active && 'text-muted', depth === 1 && 'py-[7px] pl-[30px]', depth === 2 && 'py-[7px] pl-[42px]', className)} {...props}><Icon aria-hidden="true" size={16} />{children}</a>;
});
export function NavigationLabel(props: HTMLAttributes<HTMLSpanElement>) { return <Text className="min-w-0 flex-1 truncate" {...props} />; }
export type NavigationFacet = 'arch' | 'code' | 'proc' | 'key' | 'attention';

export function NavigationCount({ facet, ...props }: HTMLAttributes<HTMLSpanElement> & { readonly facet?: NavigationFacet }) {
  return <Metadata className="nav-count shrink-0 text-right tabular-nums" data-facet={facet} {...props} />;
}
export function NavigationPending(props: HTMLAttributes<HTMLSpanElement>) { return <Text className="ml-1" {...props} />; }
export function NavigationScroll(props: HTMLAttributes<HTMLElement>) { return <nav className="min-h-0 flex-1 overflow-y-auto pb-4 pr-2 [scrollbar-gutter:stable]" {...props} />; }
export function NavigationSection(props: HTMLAttributes<HTMLDivElement>) { return <div className="mb-2 mt-2" {...props} />; }
export function NavigationHeading(props: HTMLAttributes<HTMLHeadingElement>) { return <h2 className="mb-1.5 mt-4 px-2 font-mono text-[12px] uppercase tracking-[0.08em] text-muted" {...props} />; }
export function NavigationGroup(props: HTMLAttributes<HTMLDivElement>) { return <div className="mb-0.5" {...props} />; }
export function NavigationGroupTrigger({ icon: Icon, open, empty, children, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { icon: LucideIcon; open: boolean; empty?: boolean }) {
 return <button type="button" aria-expanded={open} className={cn('nav-group flex w-full cursor-pointer items-center gap-1.5 rounded-[var(--radius-row)] pl-[6px] pr-[10px] py-[7px] text-left text-small font-[550] hover:bg-[var(--surface-hover)] focus-visible:ring-2 focus-visible:ring-ink', empty ? 'text-muted' : 'text-ink')} {...props}><ChevronRightIcon aria-hidden="true" className={cn('size-4 shrink-0 text-muted transition-transform motion-reduce:transition-none', open && 'rotate-90')} /><Icon aria-hidden="true" className="size-4 shrink-0 text-muted" />{children}</button>;
}
export function NavigationSubheading({ icon: Icon, children, empty, ...props }: HTMLAttributes<HTMLDivElement> & { icon: LucideIcon; empty?: boolean }) { return <div className={cn('flex items-center gap-2 py-[5px] pl-[30px] pr-[10px] text-[11px] uppercase tracking-[0.06em] text-muted', empty && 'font-normal')} {...props}><Icon aria-hidden="true" className="size-4 shrink-0" />{children}</div>; }
export function NavigationFooter(props: HTMLAttributes<HTMLDivElement>) { return <div className="border-t border-line py-2" {...props} />; }
