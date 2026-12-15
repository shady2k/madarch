/**
 * The shadcn/ui Badge, copied in the new-york shape and re-themed from the
 * wiki's own design tokens. The original quiet outline and filled state stay;
 * v4 adds the five semantic facets (soft tint + line + hue) and the neutral
 * monospaced badge for metadata and keys.
 */
import { forwardRef, type HTMLAttributes } from 'react';
import { cn } from '@/lib/utils.js';
import { FACET_CLASSES, type Facet } from './facets.js';

export type BadgeVariant = 'outline' | 'solid' | 'neutral' | Facet;

const variants: Record<BadgeVariant, string> = {
  outline: 'border border-line text-muted',
  solid: 'border border-ink bg-ink text-page',
  neutral: 'border border-[var(--border-strong)] bg-[var(--surface-soft)] font-mono text-secondary',
  ...FACET_CLASSES,
};

export const Badge = forwardRef<HTMLSpanElement, HTMLAttributes<HTMLSpanElement> & { variant?: BadgeVariant; status?: boolean }>(function Badge({ className, variant = 'outline', status = false, ...props }, ref) {
  return <span ref={ref} className={cn('ui-badge inline-flex shrink-0 items-center rounded-[var(--radius-row)] px-[6px] py-px text-[12px] leading-4', variants[variant], status && 'px-2 py-0.5 text-small', className)} {...props} />;
});
