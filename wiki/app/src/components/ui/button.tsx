/**
 * The shadcn/ui Button, copied in the new-york shape and re-themed from the
 * wiki's own design tokens: no shadcn theme colours, the graphite pairs stand
 * in (the tokens remain the single colour source). Radix underneath is not
 * needed for the button itself.
 */
import { forwardRef, useId, type ButtonHTMLAttributes, type ReactElement } from 'react';
import { cn } from '@/lib/utils.js';
import { spaceClasses, type SpaceAround } from './spacing.js';

type ButtonVariant = 'default' | 'ghost' | 'link' | 'outline';
type ButtonSize = keyof typeof sizeClasses;

export type ButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'disabled'> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** The room above the button, where it follows another part of its section. */
  space?: SpaceAround;
  /** Keeps the control at its own width where its column would stretch it. */
  fit?: boolean;
} & (
  | { disabled?: false; disabledReason?: string }
  | { disabled: boolean | undefined; disabledReason: string }
);

// v4 · Madarch: the primary action is the ink plate (`--action-bg`/`--action-ink`), secondary is the raised card with
// the strong outline, and ghost/link stay quiet until hovered. Every variant keeps the same 28px control height.
const variantClasses: Record<ButtonVariant, string> = {
  default: 'border border-transparent bg-[var(--action-bg)] text-[var(--action-ink)] font-semibold hover:enabled:opacity-90 active:enabled:opacity-100',
  ghost: 'border border-transparent text-secondary hover:enabled:bg-[var(--surface-hover)] hover:enabled:text-ink',
  link: 'border border-transparent text-secondary underline underline-offset-2 hover:enabled:text-ink',
  outline: 'border border-[var(--border-strong)] bg-[var(--surface-card)] text-ink hover:enabled:bg-[var(--surface-hover)]',
};

const sizeClasses = {
  default: 'h-7 px-3 text-small',
  sm: 'h-7 px-2 text-small',
  content: 'h-auto p-0 text-left text-small',
  icon: 'size-7',
  'icon-sm': 'size-6',
};

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { className, variant = 'ghost', size = 'icon', space, fit = false, disabled, disabledReason, title, 'aria-describedby': describedBy, ...props },
  ref,
): ReactElement {
  const reasonId = useId();
  // An icon button has no room for a sentence beside it, and two of them side by side must not print the same words twice
  // (ALX-3114): its reason stays the accessible description and the tooltip, and nothing shows on the page. A worded
  // button keeps the visible reason it always had.
  const iconOnly = size === 'icon' || size === 'icon-sm';
  const reason = disabled === true ? (disabledReason ?? '') : '';
  return (
    <>
      <button
        ref={ref}
        title={iconOnly && title === undefined && reason !== '' ? reason : title}
        className={cn(
          'ui-button inline-flex select-none items-center justify-center gap-2 rounded-[var(--radius-control)] outline-none transition-[color,background-color,border-color,box-shadow,opacity] duration-150 motion-reduce:transition-none',
          'focus-visible:ring-2 focus-visible:ring-ink focus-visible:ring-offset-2 focus-visible:ring-offset-page',
          'disabled:pointer-events-none disabled:opacity-50',
          variantClasses[variant],
          sizeClasses[size],
          spaceClasses(space),
          fit && 'w-fit',
          className,
        )}
        {...props}
        disabled={disabled}
        aria-describedby={disabled && reason !== '' ? [describedBy, reasonId].filter(Boolean).join(' ') : describedBy}
      />
      {disabled && reason !== ''
        ? iconOnly
          ? <span id={reasonId} className="ui-visually-hidden">{reason}</span>
          : <span id={reasonId} className="text-small text-muted">{reason}</span>
        : null}
    </>
  );
});
