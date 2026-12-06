import { Fragment, type ReactNode } from 'react';
import { TextLink } from './typography.js';

export interface ProvenancePart {
  readonly label: string;
  readonly href?: string;
}

/** One compact group. Each linked part retains its own destination. */
export function ProvenanceChip({ parts, linkProps }: {
  readonly parts: readonly ProvenancePart[];
  readonly linkProps: (href: string) => React.ComponentProps<typeof TextLink>;
}) {
  if (parts.length === 0) return null;
  return <span data-testid="provenance-chip" className="inline-flex min-w-0 max-w-full flex-wrap items-baseline gap-x-1 rounded-full border border-line px-2 py-0.5 text-small text-muted">
    {parts.map(({ label, href }, index): ReactNode => <Fragment key={index}>
      {index === 0 ? null : <span aria-hidden="true">·</span>}
      {href === undefined ? <span className="min-w-0 truncate" title={label}>{label}</span> :
        <TextLink className="min-w-0 truncate" title={label} href={href} {...linkProps(href)}>{label}</TextLink>}
    </Fragment>)}
  </span>;
}
