import type { ReactElement, ReactNode } from "react";
import { t } from "./messages.ts";

export function ChartTitle({ title }: { readonly title: string }): ReactElement {
  return (
    <h2 className="m-0 text-h2 font-semibold leading-[var(--fs-h2-line)] text-ink [font-family:var(--font-serif)]">
      {title}
    </h2>
  );
}
export function ChartEmpty({ title, note }: { readonly title: string; readonly note: string }): ReactElement {
  return (
    <div
      className="rounded-[var(--radius-card)] border border-dashed border-line px-3 py-4 text-small text-muted"
      data-testid="chart-empty"
    >
      <span className="block font-medium text-secondary">{title}</span>
      <p className="m-0 mt-1">{note}</p>
    </div>
  );
}
export function MissingValues({ labels }: { readonly labels: readonly string[] }): ReactElement | null {
  if (labels.length === 0) return null;
  return (
    <p className="m-0 text-meta text-muted" data-testid="chart-missing">
      {t("missing-values", { labels: labels.join(", ") })}
    </p>
  );
}
export function ListFallback({
  entries,
}: {
  readonly entries: readonly { readonly label: string; readonly value?: string }[];
}): ReactElement {
  return (
    <ul className="m-0 flex list-none flex-col gap-1 p-0 text-small">
      {entries.map((entry) => (
        <li key={entry.label} className="flex items-baseline justify-between gap-2">
          <span>{entry.label}</span>
          {entry.value === undefined ? null : <span className="tabular-nums text-muted">{entry.value}</span>}
        </li>
      ))}
    </ul>
  );
}
export function ChartShell({ children }: { readonly children: ReactNode }): ReactElement {
  return (
    <section className="ui-charts rounded-[var(--radius-card)] border border-line bg-[var(--surface-card)] p-4">
      <div className="flex flex-col gap-2">{children}</div>
    </section>
  );
}
