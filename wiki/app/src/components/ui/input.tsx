/**
 * The shadcn/ui Input, copied in the new-york shape and re-themed from the
 * wiki's own design tokens: the line border, the control radius, the ink ring.
 */
import { forwardRef, type InputHTMLAttributes } from 'react';
import { cn } from '@/lib/utils.js';

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement> & { shellSearch?: boolean }>(function Input({ className, type = 'text', shellSearch = false, ...props }, ref) {
  return (
    <input
      ref={ref}
      type={type}
      className={cn(
        'ui-input h-[var(--control-page)] w-full rounded-[var(--radius-control)] border border-[var(--border-strong)] bg-[var(--surface-card)] px-3 text-small text-ink outline-none placeholder:text-muted placeholder:opacity-100',
        'aria-invalid:border-ink aria-invalid:ring-2 aria-invalid:ring-ink/30 focus-visible:ring-2 focus-visible:ring-ink focus-visible:ring-offset-2 focus-visible:ring-offset-page disabled:cursor-not-allowed disabled:opacity-50',
        // The top bar's search keeps its own 34px height and the card radius (v4 · Madarch).
        shellSearch && 'shell-search-input h-[34px] rounded-[var(--radius-card)]',
        className,
      )}
      {...props}
    />
  );
});
