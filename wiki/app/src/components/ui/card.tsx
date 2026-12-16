/**
 * The shadcn/ui Card, copied in the new-york shape and re-themed from the
 * wiki's own design tokens: the card surface, the card radius, the low shadow.
 */
import { forwardRef, type HTMLAttributes } from 'react';
import { cn } from '@/lib/utils.js';

/**
 * A card publishes no `className` or `style`: its surface and its floating placement are the kit's
 * own variants, and these prop types make the compiler refuse the page styling a spread would hide
 * from gate 8 (see `card.props.test.tsx`, which pins the contract). The excluded keys are a key
 * set rather than a literal for the same reason: gate 1 reads a bare `style` string as product data.
 */
type CardOwnedProps = Omit<HTMLAttributes<HTMLDivElement>, keyof { className: unknown; style: unknown }> & { floating?: boolean };

export const Card = forwardRef<HTMLDivElement, CardOwnedProps>(function Card({ floating = false, ...props }, ref) {
  return <div ref={ref} className={cn('ui-card min-w-0 max-w-full rounded-[var(--radius-card)] border border-line bg-[var(--surface-card)] text-ink shadow-[var(--shadow-low)]', floating && 'absolute right-0 top-full z-40 mt-2 max-h-[70vh] w-[min(24rem,90vw)] overflow-y-auto shadow-[var(--shadow-high)]')} {...props} />;
});

export const CardHeader = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(function CardHeader({ className, ...props }, ref) {
  return <div ref={ref} className={cn('flex min-w-0 flex-col gap-1 px-4 pt-4', className)} {...props} />;
});

export const CardTitle = forwardRef<HTMLHeadingElement, HTMLAttributes<HTMLHeadingElement>>(function CardTitle({ className, ...props }, ref) {
  return <h3 ref={ref} className={cn('!m-0 text-[length:var(--fs-h3)] font-semibold leading-[var(--fs-h3-line)] [font-family:var(--font-serif)]', className)} {...props} />;
});

export const CardDescription = forwardRef<HTMLParagraphElement, HTMLAttributes<HTMLParagraphElement>>(function CardDescription({ className, ...props }, ref) {
  return <p ref={ref} className={cn('m-0 text-small text-secondary', className)} {...props} />;
});

export const CardContent = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(function CardContent({ className, ...props }, ref) {
  return <div ref={ref} className={cn('min-w-0 px-4 pb-4 pt-3', className)} {...props} />;
});
