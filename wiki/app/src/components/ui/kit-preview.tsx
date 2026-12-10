/** Layout primitives for the kit's live component examples. */
import { useId, type ReactNode } from 'react';
import { cn } from '@/lib/utils.js';

type KitContentProps = { title: string; description?: string; children: ReactNode; className?: string };

export function KitPageLayout({ title, description, children, className }: KitContentProps) {
  return <main className={cn('ui-kit-page mx-auto grid w-full gap-8 p-4 text-ink md:p-8', className)}>
    <header className="grid gap-3">
      <h1 className="m-0 text-title font-semibold leading-tight">{title}</h1>
      {description && <p className="m-0 text-body text-secondary">{description}</p>}
    </header>
    {children}
  </main>;
}

export function KitSection({ title, description, children, className }: KitContentProps) {
  const id = useId();
  return <section aria-labelledby={id} className={cn('grid min-w-0 gap-4 rounded-[var(--radius-card)] border border-line bg-[var(--surface-card)] p-4 md:p-6', className)}>
    <header className="grid gap-2">
      <h2 id={id} className="m-0 text-h2 font-semibold leading-tight">{title}</h2>
      {description && <p className="m-0 text-small text-secondary">{description}</p>}
    </header>
    <div className="flex min-w-0 flex-wrap items-start gap-6">{children}</div>
  </section>;
}

export function KitState({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  const id = useId();
  return <div role="group" aria-labelledby={id} className={cn('grid min-w-0 max-w-full gap-3', className)}>
    <p id={id} className="m-0 text-small font-medium text-secondary">{label}</p>
    <div className="min-w-0">{children}</div>
  </div>;
}

/** The kit's own width for a state that reviews the kit at a phone's width. */
export function KitNarrow({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('grid w-[390px] max-w-full gap-4', className)} data-testid="kit-narrow">{children}</div>;
}

/** One state of a figure that fills the section rather than standing beside its neighbours. */
export function KitFigureState({ label, children }: { label: string; children: ReactNode }) {
  return <KitState label={label} className="w-full">{children}</KitState>;
}

export function KitDrawingSample({ caption, children }: { caption: ReactNode; children: ReactNode }) {
  return <figure>{children}<figcaption>{caption}</figcaption></figure>;
}

/** The work area a loading mark stands over: the strip rides its top edge, as it does above the column that scrolls. */
export function KitWorkAreaSample({ children }: { children: ReactNode }) {
  return <div className="page-loading-sample">{children}</div>;
}

/** Fixed presentation of the kit's progress and menu examples. */
export function KitProgressSample({ children }: { children: ReactNode }) {
  return <div className="grid w-80 max-w-full gap-3">{children}</div>;
}
export function KitMenuSample({ children }: { children: ReactNode }) {
  return <div className="w-56 rounded-lg border border-line bg-page p-1 text-ink shadow" data-testid="kit-choice-open" aria-hidden="true">{children}</div>;
}
export function KitMenuSampleItem({ selected = false, children }: { selected?: boolean; children: ReactNode }) {
  return <div className={cn('px-2 py-1.5 text-small', selected && 'rounded bg-chrome')}>{children}</div>;
}
