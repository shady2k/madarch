import { Fragment, type ReactElement } from "react";
import { cn, record, type UiReactComponentProps } from "@madarch/contract-ui";

interface ChartRow {
  readonly label: string;
  readonly value: number;
}

const WIDTH_STEPS = [
  "w-[0%]",
  "w-[5%]",
  "w-[10%]",
  "w-[15%]",
  "w-[20%]",
  "w-[25%]",
  "w-[30%]",
  "w-[35%]",
  "w-[40%]",
  "w-[45%]",
  "w-[50%]",
  "w-[55%]",
  "w-[60%]",
  "w-[65%]",
  "w-[70%]",
  "w-[75%]",
  "w-[80%]",
  "w-[85%]",
  "w-[90%]",
  "w-[95%]",
  "w-[100%]",
] as const;

const PALETTE_CLASSES = [
  "bg-[var(--facet-arch)]",
  "bg-[var(--facet-code)]",
  "bg-[var(--facet-proc)]",
  "bg-[var(--facet-key)]",
  "bg-[var(--facet-risk)]",
  "bg-ink",
  "bg-muted",
] as const;

function widthClass(value: number, total: number): string {
  const pct = total > 0 ? Math.min(100, Math.max(0, Math.round((value / total) * 100))) : 0;
  return WIDTH_STEPS[Math.round(pct / 5)] ?? "w-[0%]";
}

function formatShare(value: number, total: number): string {
  if (total <= 0) return "0%";
  const pct = (value / total) * 100;
  return pct > 0 && pct < 1 ? "<1%" : `${String(Math.round(pct))}%`;
}

function parseRow(entry: unknown): ChartRow | undefined {
  const row = record(entry);
  if (!row || typeof row.label !== "string" || typeof row.value !== "number" || !Number.isFinite(row.value)) {
    return undefined;
  }
  return { label: row.label, value: Math.max(0, row.value) };
}

function parseRows(raw: unknown): readonly ChartRow[] {
  const list: unknown = record(raw)?.rows ?? record(raw)?.items ?? raw;
  return Array.isArray(list) ? list.map(parseRow).filter((r): r is ChartRow => r !== undefined) : [];
}

function BarRows({ rows, max }: { readonly rows: readonly ChartRow[]; readonly max: number }): ReactElement {
  return (
    <div className="flex flex-col gap-1">
      {rows.map((row) => {
        const pct = max > 0 ? Math.round((row.value / max) * 100) : 0;
        return (
          <div key={row.label} className="flex flex-col gap-1">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span className="text-small text-ink">{row.label}</span>
              <span className="text-meta text-muted">{String(row.value)}</span>
            </div>
            <div
              role="progressbar"
              aria-valuenow={pct}
              aria-valuemin={0}
              aria-valuemax={100}
              className="relative h-2 w-full overflow-hidden rounded-[var(--radius-full)] bg-[var(--surface-active)]"
            >
              <div className={cn("h-full bg-[var(--action-bg)]", widthClass(row.value, max))} />
            </div>
          </div>
        );
      })}
    </div>
  );
}

function StackedChart({ rows, title }: { readonly rows: readonly ChartRow[]; readonly title: string }): ReactElement {
  const total = rows.reduce((sum, row) => sum + row.value, 0);
  return (
    <div className="w-full max-w-2xl" data-state={total > 0 ? "filled" : "empty"}>
      <div className="mb-2 flex items-baseline justify-between gap-2">
        <h2 className="m-0 text-section font-semibold text-ink">{title}</h2>
        <span className="text-meta text-muted">{String(total)}</span>
      </div>
      <div className="flex h-3 w-full overflow-hidden rounded-[var(--radius-full)] bg-[var(--surface-active)]">
        {rows
          .filter((row) => row.value > 0)
          .map((row, idx) => (
            <div
              key={row.label}
              title={`${row.label}: ${String(row.value)} (${formatShare(row.value, total)})`}
              className={cn("h-full", PALETTE_CLASSES[idx % PALETTE_CLASSES.length], widthClass(row.value, total))}
            />
          ))}
      </div>
      <div className="mt-2 flex flex-wrap gap-3 text-small text-secondary">
        {rows.map((row, idx) => (
          <span key={row.label} className="inline-flex items-center gap-1.5">
            <span className={cn("inline-block size-2.5 rounded-full", PALETTE_CLASSES[idx % PALETTE_CLASSES.length])} />
            <span>{row.label}</span>
            <span className="text-muted">{formatShare(row.value, total)}</span>
          </span>
        ))}
      </div>
    </div>
  );
}

const strProp = (props: UiReactComponentProps["context"]["props"], key: string, fb: string): string =>
  typeof props?.[key] === "string" ? props[key] : fb;

export default function ChartsComponent({ context }: UiReactComponentProps): ReactElement {
  const title = strProp(context.props, "title", "Chart");
  const kind = strProp(context.props, "kind", "bar");
  const rows = parseRows(context.props?.rows ?? context.data);
  if (!rows.length) return <p className="m-0 text-small text-muted">No chart data available.</p>;
  const max = rows.reduce((top, row) => Math.max(top, row.value), 0);

  return (
    <section className="ui-charts rounded-[var(--radius-card)] border border-line bg-[var(--surface-card)] p-4">
      <div className="flex flex-col gap-2">
        {kind === "stacked" ? (
          <StackedChart rows={rows} title={title} />
        ) : (
          <Fragment>
            <h2 className="m-0 text-section font-semibold text-ink">{title}</h2>
            <BarRows rows={rows} max={max} />
          </Fragment>
        )}
      </div>
    </section>
  );
}
