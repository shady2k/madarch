/**
 * The shadcn/ui Badge, copied in the new-york shape and re-themed from the
 * wiki's own design tokens. The original quiet outline and filled state stay;
 * v4 adds the five semantic facets (soft tint + line + hue) and the neutral
 * monospaced badge for metadata and keys.
 */
import { forwardRef, type HTMLAttributes } from 'react';
import { cn } from '@/lib/utils.js';

// The five semantic facets (v4 · Madarch). Their names are design-token names, not catalogue data; deriving the union
// from the keys keeps the facet table as the one place that spells them.
const facetClasses = {
  arch: 'border border-[var(--facet-arch-line)] bg-[var(--facet-arch-soft)] text-[var(--facet-arch)]',
  code: 'border border-[var(--facet-code-line)] bg-[var(--facet-code-soft)] text-[var(--facet-code)]',
  proc: 'border border-[var(--facet-proc-line)] bg-[var(--facet-proc-soft)] text-[var(--facet-proc)]',
  key: 'border border-[var(--facet-key-line)] bg-[var(--facet-key-soft)] text-[var(--facet-key)]',
  risk: 'border border-[var(--facet-risk-line)] bg-[var(--facet-risk-soft)] text-[var(--facet-risk)]',
} as const;

export type BadgeFacet = keyof typeof facetClasses;
export type BadgeVariant = 'outline' | 'solid' | 'neutral' | BadgeFacet;

const variants: Record<BadgeVariant, string> = {
  outline: 'border border-line text-muted',
  solid: 'border border-ink bg-ink text-page',
  neutral: 'border border-[var(--border-strong)] bg-[var(--surface-soft)] font-mono text-secondary',
  ...facetClasses,
};

export const Badge = forwardRef<HTMLSpanElement, HTMLAttributes<HTMLSpanElement> & { variant?: BadgeVariant; status?: boolean }>(function Badge({ className, variant = 'outline', status = false, ...props }, ref) {
  return <span ref={ref} className={cn('ui-badge inline-flex shrink-0 items-center rounded-[var(--radius-row)] px-[6px] py-px text-[12px] leading-4', variants[variant], status && 'px-2 py-0.5 text-small', className)} {...props} />;
});
