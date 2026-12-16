/** Choice cards used by first-open and preference dialogs. */
import type { HTMLAttributes, LabelHTMLAttributes } from 'react';
import { cn } from '@/lib/utils.js';
export function ChoiceCard({ className, ...props }: LabelHTMLAttributes<HTMLLabelElement>) { return <label className={cn('flex cursor-pointer items-start gap-2.5 rounded-[var(--radius-card)] border border-[var(--border-strong)] bg-[var(--surface-card)] px-3 py-2 text-ink hover:bg-[var(--surface-hover)] has-[:is(:checked,[data-state=checked])]:border-[var(--text-muted)] has-[:is(:checked,[data-state=checked])]:bg-[var(--surface-active)] has-[:focus-visible]:outline-2 has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-50', className)} {...props} />; }
export function ChoiceDescription(props: HTMLAttributes<HTMLSpanElement>) { return <span className="text-small text-secondary" {...props} />; }
