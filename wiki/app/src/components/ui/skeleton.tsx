/**
 * The shadcn/ui Skeleton: a quiet pulsing bar that stands where text will be,
 * in the wiki's own surface token. It is decorative by default and can
 * carry a role or accessible label for a loading state.
 */
import type { HTMLAttributes } from 'react';
import { cn } from '@/lib/utils.js';

/** The place a page's part will take, named by the part: a title, a row, a row of choices, a block that fills its column. */
export type SkeletonShape = 'heading' | 'title' | 'row' | 'line' | 'short-line' | 'label' | 'wide-block' | 'panel' | 'short-row' | 'medium-block';

const shapes: Record<SkeletonShape, string> = {
  heading: 'h-9 w-72',
  title: 'h-[var(--control-page)] w-72',
  row: 'h-6 w-72',
  line: 'h-5 w-full',
  'short-line': 'h-5 w-4/5',
  label: 'h-5 w-48',
  'wide-block': 'h-10 w-80',
  panel: 'h-16 w-full',
  'short-row': 'h-6 w-40',
  'medium-block': 'h-10 w-64',
};

export function Skeleton({ className, shape, ...props }: HTMLAttributes<HTMLDivElement> & { shape?: SkeletonShape }) {
  const decorative = props.role === undefined && props['aria-label'] === undefined;
  return <div aria-hidden={decorative ? true : undefined} className={cn('ui-skeleton max-w-full animate-pulse rounded-[var(--radius-row)] bg-[var(--surface-active)] motion-reduce:animate-none', shape !== undefined && shapes[shape], className)} {...props} />;
}
