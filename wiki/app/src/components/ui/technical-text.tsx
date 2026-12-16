import type { HTMLAttributes } from 'react';
import { cn } from '@/lib/utils.js';
export function TechnicalText({ className, surface, ...props }: HTMLAttributes<HTMLPreElement> & { readonly surface?: boolean }) {
  return <pre className={cn('m-0 whitespace-pre-wrap [overflow-wrap:anywhere] font-mono text-[length:var(--fs-code)] leading-[var(--fs-code-line)]', surface && 'rounded-[var(--radius-code)] border border-line bg-[var(--surface-code)] p-3 text-[var(--code-ink)]', className)} {...props} />;
}
