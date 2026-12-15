/**
 * The shadcn/ui Textarea in the Input's re-themed shape: the line border, the
 * control radius, the ink ring.
 */
import { forwardRef, type TextareaHTMLAttributes } from 'react';
import { cn } from '@/lib/utils.js';
import { spaceClasses, type SpaceAround } from './spacing.js';

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement> & { space?: SpaceAround }>(function Textarea({ className, rows = 3, space, ...props }, ref) {
  return (
    <textarea
      ref={ref}
      rows={rows}
      className={cn(
        'ui-textarea block min-h-[var(--control-page)] w-full rounded-[var(--radius-control)] border border-[var(--border-strong)] bg-[var(--surface-card)] px-3 py-2 text-body text-ink hover:enabled:border-[var(--text-muted)] outline-none placeholder:text-muted',
        'aria-invalid:border-ink aria-invalid:ring-2 aria-invalid:ring-ink/30 focus-visible:ring-2 focus-visible:ring-ink focus-visible:ring-offset-2 focus-visible:ring-offset-page disabled:cursor-not-allowed disabled:opacity-50',
        spaceClasses(space),
        className,
      )}
      {...props}
    />
  );
});
