import type { HTMLAttributes, DetailsHTMLAttributes } from 'react';
import { cn } from '@/lib/utils.js';
import { gapClasses, spaceClasses, type Space, type SpaceAround } from './spacing.js';

/** A group a reader opens: an inline block, or a box of its own (`card`); a section's own anchor keeps its landing place
 * clear of the chrome (`anchor`). */
export function Disclosure({ card = false, anchor = false, small = false, space, className, ...props }: DetailsHTMLAttributes<HTMLDetailsElement> & {
  readonly card?: boolean;
  readonly anchor?: boolean;
  readonly small?: boolean;
  readonly space?: SpaceAround;
}) {
  return <details className={cn(card && 'ui-disclosure rounded-[var(--radius-card)] border border-line bg-[var(--surface-soft)] px-3 py-2', anchor && 'scroll-mt-4', small && 'text-small', spaceClasses(space), className)} {...props} />;
}

/** The line a reader clicks: a row of parts that wraps (`row`), standing on the baseline of its first part or centred,
 * taking its row's whole width (`full`), in the quiet tone (`muted`), with room above and below (`spacious`). */
export function DisclosureSummary({ row = false, align, full = false, muted = false, small = false, spacious = false, gapX, gapY, className, ...props }: HTMLAttributes<HTMLElement> & {
  readonly row?: boolean;
  readonly align?: 'center' | 'baseline';
  readonly full?: boolean;
  readonly muted?: boolean;
  readonly small?: boolean;
  readonly spacious?: boolean;
  readonly gapX?: Space;
  readonly gapY?: Space;
}) {
  return <summary className={cn('cursor-pointer rounded-[var(--radius-row)] outline-none transition-colors hover:text-ink focus-visible:ring-2 focus-visible:ring-ink', row && 'flex flex-wrap', align === 'baseline' && 'items-baseline', align === 'center' && 'items-center', full && 'w-full', muted && 'text-muted', small && 'text-small', spacious && 'py-3', gapClasses(undefined, gapX, gapY), className)} {...props} />;
}
