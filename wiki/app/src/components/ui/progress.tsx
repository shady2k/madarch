/** shadcn/ui progress, using Radix for determinate and indeterminate semantics. */
import { forwardRef, type ComponentProps } from 'react';
import * as ProgressPrimitive from '@radix-ui/react-progress';
import { cn } from '@/lib/utils.js';

export const Progress = forwardRef<HTMLDivElement, ComponentProps<typeof ProgressPrimitive.Root> & { prominent?: boolean; thin?: boolean }>(function Progress({ className, value, max = 100, prominent = false, thin = false, ...props }, ref) {
  const limit = Number.isFinite(max) && max > 0 ? max : 100;
  const current = typeof value === 'number' && Number.isFinite(value) ? Math.min(limit, Math.max(0, value)) : null;
  return <ProgressPrimitive.Root ref={ref} value={current} max={limit} className={cn('relative h-2 w-full overflow-hidden rounded-[var(--radius-full)] bg-[var(--surface-active)]', prominent && 'h-2.5', thin && 'h-1.5', className)} {...props}>
    <ProgressPrimitive.Indicator className="h-full w-full bg-[var(--action-bg)] transition-transform motion-reduce:transition-none data-[state=indeterminate]:opacity-50" style={{ transform: current === null ? undefined : `translateX(-${100 - current / limit * 100}%)` }} />
  </ProgressPrimitive.Root>;
});
