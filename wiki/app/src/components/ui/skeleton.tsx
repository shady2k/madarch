/**
 * The shadcn/ui Skeleton: a quiet pulsing bar that stands where text will be,
 * in the wiki's own surface token. It is decoration: the region it sits in
 * says it is busy.
 */
import type { HTMLAttributes } from 'react';
import { cn } from '@/lib/utils.js';

export function Skeleton({ className, shape, ...props }: HTMLAttributes<HTMLDivElement> & { shape?: 'heading' | 'line' | 'short-line' | 'kit-label' | 'kit-control' }) {
  return <div aria-hidden="true" className={cn('ui-skeleton animate-pulse rounded-[var(--radius-row)] bg-[var(--surface-active)] motion-reduce:animate-none', shape === 'heading' && 'h-9 w-72', shape === 'line' && 'h-5 w-full', shape === 'short-line' && 'h-5 w-4/5', shape === 'kit-label' && 'h-6 w-40', shape === 'kit-control' && 'h-10 w-64', className)} {...props} />;
}
