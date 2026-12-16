import { Fragment, type ReactNode } from 'react';
import { TextLink } from './typography.js';

export interface ProvenancePart {
  readonly label: string;
  readonly href?: string;
}

/** One compact group. Each linked part retains its own destination. The group is a quiet run of text, not a pill: the
 * same 12.5px as the metadata line it stands in, and a link takes its rule only on hover (ALX-3062). */
export function ProvenanceChip({ parts, linkProps }: {
  readonly parts: readonly ProvenancePart[];
  readonly linkProps: (href: string) => React.ComponentProps<typeof TextLink>;
}) {
  if (parts.length === 0) return null;
  return <span data-testid="provenance-chip" className="provenance-line inline-flex min-w-0 max-w-full flex-wrap items-baseline gap-x-1 text-meta text-muted">
    {parts.map(({ label, href }, index): ReactNode => <Fragment key={index}>
      {index === 0 ? null : <span aria-hidden="true">·</span>}
      {href === undefined ? <span className="min-w-0 truncate" title={label}>{label}</span> :
        <TextLink className="min-w-0 truncate rounded-[var(--radius-row)] focus-visible:outline-2" title={label} href={href} {...linkProps(href)}>{label}</TextLink>}
    </Fragment>)}
  </span>;
}
