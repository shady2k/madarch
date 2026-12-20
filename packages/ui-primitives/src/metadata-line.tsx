import type { AnchorHTMLAttributes, ReactNode } from "react";
import { InlineGroup } from "./layout-primitives.tsx";
import { Metadata } from "./typography.tsx";

interface LabelledValue {
  readonly label: string;
  readonly value: ReactNode;
}

export function MetadataLine({
  items,
  children,
}: {
  readonly items: readonly LabelledValue[];
  readonly children?: ReactNode;
}) {
  if (items.length === 0 && children == null) return null;
  return (
    <InlineGroup flush align="baseline" gapX={3} gapY={1} data-testid="header-metadata">
      {items.map(({ label, value }, index) => (
        <Metadata key={index}>
          {label === "" ? null : `${label} `}
          {value}
        </Metadata>
      ))}
      {children}
    </InlineGroup>
  );
}

export function StatsStrip({ items }: { readonly items: readonly LabelledValue[] }) {
  if (items.length === 0) return null;
  return (
    <dl className="m-0 flex flex-wrap gap-x-8 gap-y-2" data-testid="stats-strip">
      {items.map(({ label, value }, index) => (
        <div key={index} className="flex items-baseline gap-2">
          <dt className="text-small text-muted">{label}</dt>
          <dd className="m-0 font-semibold tabular-nums text-ink">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function LinkChip({ children, ...props }: AnchorHTMLAttributes<HTMLAnchorElement>) {
  return (
    <a
      className="inline-flex min-w-0 max-w-full items-center rounded-[var(--radius-pill)] border border-line bg-[var(--surface-soft)] px-2 py-0.5 text-meta text-ink hover:bg-[var(--surface-hover)] focus-visible:outline-2"
      {...props}
    >
      <span className="truncate">{children}</span>
    </a>
  );
}
