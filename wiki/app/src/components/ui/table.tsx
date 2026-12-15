/**
 * The shadcn/ui Table, copied in the new-york shape and re-themed from the
 * wiki's own design tokens: the line border, the small type step, the zebra
 * and hover surfaces. A wide table scrolls inside its own container, never the
 * page.
 */
import { forwardRef, useLayoutEffect, useRef, type AnchorHTMLAttributes, type ColHTMLAttributes, type HTMLAttributes, type ReactNode, type TdHTMLAttributes, type ThHTMLAttributes } from 'react';
import { cn } from '@/lib/utils.js';
import { Button, type ButtonProps } from './button.js';
import { TextLink } from './typography.js';

type TableProps = HTMLAttributes<HTMLTableElement> & {
  layout?: 'auto' | 'fixed';
  density?: 'default' | 'compact';
  stickyHeader?: boolean;
  narrow?: boolean;
  columns?: ReactNode;
};

/**
 * A sticky header follows the document when the table fits. Wide tables have their own scrollport to keep both the
 * horizontal scrolling and the sticky header local to the table.
 */
export const Table = forwardRef<HTMLTableElement, TableProps>(function Table({ className, layout = 'auto', density = 'default', stickyHeader = false, narrow = false, columns, children, ...props }, ref) {
  const wrapper = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const wrap = wrapper.current;
    const table = wrap?.querySelector('table');
    if (!stickyHeader || wrap == null || table == null) return;
    const measure = () => {
      wrap.toggleAttribute('data-wide', table.offsetWidth > wrap.clientWidth);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(wrap);
    observer.observe(table);
    return () => {
      observer.disconnect();
      wrap.removeAttribute('data-wide');
    };
  }, [stickyHeader]);
  return (
    <div ref={wrapper} className={cn('table-wrap ui-table-wrap relative w-full rounded-[var(--radius-card)] border border-line bg-[var(--surface-card)] text-ink', stickyHeader
      ? 'table-wrap-sticky [&_thead_th]:sticky [&_thead_th]:top-0 [&_thead_th]:z-10 [&_thead_th]:bg-[var(--surface-soft)]'
      : 'overflow-x-auto', narrow && 'max-w-[var(--measure)]')}>
      <table ref={ref} className={cn('ui-table m-0 w-full caption-bottom border-collapse text-body', layout === 'fixed' && 'table-fixed min-w-full', density === 'compact' && '[&_td]:px-2 [&_th]:px-2', className)} {...props}>
        {columns == null ? children : <><colgroup>{columns}</colgroup>{children}</>}
      </table>
    </div>
  );
});

export const TableHeader = forwardRef<HTMLTableSectionElement, HTMLAttributes<HTMLTableSectionElement>>(function TableHeader({ className, ...props }, ref) {
  return <thead ref={ref} className={cn('bg-[var(--surface-soft)] [&_tr]:border-b [&_tr]:border-line', className)} {...props} />;
});

export const TableBody = forwardRef<HTMLTableSectionElement, HTMLAttributes<HTMLTableSectionElement>>(function TableBody({ className, ...props }, ref) {
  return <tbody ref={ref} className={cn('[&_tr:last-child]:border-0', className)} {...props} />;
});

export const TableRow = forwardRef<HTMLTableRowElement, HTMLAttributes<HTMLTableRowElement>>(function TableRow({ className, ...props }, ref) {
  return <tr ref={ref} className={cn('border-b border-line transition-colors hover:bg-[var(--surface-hover)] focus-within:bg-[var(--surface-hover)] motion-reduce:transition-none', className)} {...props} />;
});

export const TableHead = forwardRef<HTMLTableCellElement, ThHTMLAttributes<HTMLTableCellElement> & { numeric?: boolean; code?: boolean }>(function TableHead({ className, align, numeric = false, code = false, ...props }, ref) {
  return <th ref={ref} className={cn('whitespace-nowrap px-2.5 py-1.5 text-left align-bottom text-meta font-semibold text-secondary', numeric && 'w-[100px] min-w-[88px] max-w-[110px] tabular-nums', (numeric || align === 'right') && 'text-right', align === 'center' && 'text-center', code && 'w-24 whitespace-nowrap', className)} {...props} />;
});

export const TableCell = forwardRef<HTMLTableCellElement, TdHTMLAttributes<HTMLTableCellElement> & { numeric?: boolean; code?: boolean; primary?: boolean }>(function TableCell({ className, align, numeric = false, code = false, primary = false, ...props }, ref) {
  return <td ref={ref} className={cn('px-2.5 py-1.5 align-top text-body text-ink', numeric && 'w-[100px] min-w-[88px] max-w-[110px] tabular-nums', (numeric || align === 'right') && 'text-right', align === 'center' && 'text-center', code && 'w-24 whitespace-nowrap', primary && 'min-w-[180px]', className)} {...props} />;
});

export function TableSortButton({ className, ...props }: ButtonProps) {
  return <Button variant="ghost" size="sm" className={cn('-ml-2', className)} {...props} />;
}

export function TablePrimaryLink({ className, ...props }: AnchorHTMLAttributes<HTMLAnchorElement>) {
  return <TextLink className={cn('font-medium text-ink no-underline hover:underline hover:underline-offset-4 focus-visible:underline', className)} {...props} />;
}

export function TableCodeLink({ className, ...props }: AnchorHTMLAttributes<HTMLAnchorElement>) {
  return <TextLink className={cn('font-mono text-small text-muted whitespace-nowrap no-underline hover:text-ink hover:underline hover:underline-offset-4 focus-visible:underline', className)} {...props} />;
}

export function TableCodeText({ className, ...props }: HTMLAttributes<HTMLSpanElement>) {
  return <span className={cn('font-mono text-small text-muted whitespace-nowrap', className)} {...props} />;
}

export function TableDateText({ className, ...props }: HTMLAttributes<HTMLSpanElement>) {
  return <span className={cn('font-mono text-small text-secondary tabular-nums whitespace-nowrap', className)} {...props} />;
}

export function TableClampedText({ className, ...props }: HTMLAttributes<HTMLSpanElement>) {
  return <span className={cn('line-clamp-2 block min-w-0 max-w-[46ch] text-secondary', className)} {...props} />;
}

export function TableMutedDash() {
  return <span className="text-muted">—</span>;
}

export function TableEmptyState({ title, description, actions, className, ...props }: HTMLAttributes<HTMLDivElement> & {
  readonly title: ReactNode;
  readonly description?: ReactNode;
  readonly actions?: ReactNode;
}) {
  return (
    <div className={cn('rounded-[var(--radius-card)] border border-line bg-[var(--surface-soft)] px-6 py-9 text-center', className)} {...props}>
      <p className="m-0 mb-1.5 text-body font-semibold text-ink">{title}</p>
      {description === undefined ? null : <p className="mx-auto mb-4 max-w-[44ch] text-small text-muted">{description}</p>}
      {actions === undefined ? null : <div className="inline-flex flex-wrap items-center justify-center gap-2">{actions}</div>}
    </div>
  );
}

/** Named column sizes keep fixed tables readable while the table container handles overflow. */
type ColumnWidth = 'auto' | 'xs' | 'sm' | 'md' | 'lg' | 'xl';
const columnWidths: Record<ColumnWidth, string> = { auto: '', xs: 'w-14', sm: 'w-16', md: 'w-20', lg: 'w-28', xl: 'w-32' };
export function TableColumn({ width = 'auto', className, ...props }: ColHTMLAttributes<HTMLTableColElement> & { width?: ColumnWidth }) {
  return <col className={cn(columnWidths[width], className)} {...props} />;
}
