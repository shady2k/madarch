import { t } from "./messages.ts";
import { Fragment, type ReactElement } from "react";
import { cn, record, type UiReactComponentProps } from "@madarch/contract-ui";
import { allocateStackedPercents, widthClass, widthClassForPercent } from "./widths.ts";

interface ChartRow {
  readonly label: string;
  readonly value: number;
}

const PALETTE_CLASSES = [
  "bg-[var(--chart-cat-1)]",
  "bg-[var(--chart-cat-2)]",
  "bg-[var(--chart-cat-3)]",
  "bg-[var(--chart-cat-4)]",
  "bg-[var(--chart-cat-5)]",
  "bg-[var(--chart-cat-6)]",
  "bg-[var(--chart-cat-7)]",
] as const;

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

function BarRows({
  rows,
  max,
  showPercent,
}: {
  readonly rows: readonly ChartRow[];
  readonly max: number;
  readonly showPercent?: boolean;
}): ReactElement {
  return (
    <div className="flex flex-col gap-1">
      {rows.map((row) => {
        const pct = max > 0 ? Math.round((row.value / max) * 100) : 0;
        return (
          <div key={row.label} className="flex flex-col gap-1">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span className="text-small text-ink">{row.label}</span>
              <span className="text-meta tabular-nums text-muted">
                {showPercent ? `${String(pct)}%` : String(row.value)}
              </span>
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

interface ColoredSegment extends ChartRow {
  readonly color: string;
  readonly percent: number;
}

function StackedLegend({
  segments,
  total,
}: {
  readonly segments: readonly ColoredSegment[];
  readonly total: number;
}): ReactElement {
  return (
    <div className="mt-2 flex flex-wrap gap-3 text-small text-secondary">
      {segments.map((seg) => (
        <span
          key={seg.label}
          data-part="legend-item"
          data-segment={seg.label}
          className="inline-flex items-center gap-1.5"
        >
          <span
            data-part="legend-swatch"
            className={cn("inline-block size-2.5 rounded-[var(--radius-full)]", seg.color)}
          />
          <span>{seg.label}</span>
          <span className="tabular-nums text-muted">{formatShare(seg.value, total)}</span>
        </span>
      ))}
    </div>
  );
}

function StackedChart({ rows, title }: { readonly rows: readonly ChartRow[]; readonly title: string }): ReactElement {
  const total = rows.reduce((sum, row) => sum + row.value, 0);
  const percents = allocateStackedPercents(rows.map((row) => row.value));
  const segments: readonly ColoredSegment[] = rows.map((row, idx) => ({
    ...row,
    color: PALETTE_CLASSES[idx % PALETTE_CLASSES.length] ?? "bg-ink",
    percent: percents[idx] ?? 0,
  }));
  return (
    <div className="w-full max-w-2xl" data-state={total > 0 ? "filled" : "empty"}>
      <div className="mb-2 flex items-baseline justify-between gap-2">
        <h2 className="m-0 text-h2 font-semibold leading-[var(--fs-h2-line)] text-ink [font-family:var(--font-serif)]">
          {title}
        </h2>
        <span className="text-meta tabular-nums text-muted">{String(total)}</span>
      </div>
      <div className="flex h-3 w-full overflow-hidden rounded-[var(--radius-full)] bg-[var(--surface-active)]">
        {segments
          .filter((seg) => seg.value > 0)
          .map((seg) => (
            <div
              key={seg.label}
              data-part="strip"
              data-segment={seg.label}
              title={`${seg.label}: ${String(seg.value)} (${formatShare(seg.value, total)})`}
              className={cn("h-full", seg.color, widthClassForPercent(seg.percent))}
            />
          ))}
      </div>
      <StackedLegend segments={segments} total={total} />
    </div>
  );
}

const strProp = (props: UiReactComponentProps["context"]["props"], key: string, fb: string): string =>
  typeof props?.[key] === "string" ? props[key] : fb;

const resolveMax = (rawMax: unknown, rows: readonly ChartRow[]): number =>
  typeof rawMax === "number" && Number.isFinite(rawMax) && rawMax > 0
    ? rawMax
    : rows.reduce((top, row) => Math.max(top, row.value), 0);

function ChartBody(p: { kind: string; title: string; rows: readonly ChartRow[]; max: number }) {
  if (p.kind === "stacked") return <StackedChart rows={p.rows} title={p.title} />;
  if (p.kind === "progress") return <BarRows rows={p.rows} max={p.max} showPercent />;
  return (
    <Fragment>
      <h2 className="m-0 text-h2 font-semibold leading-[var(--fs-h2-line)] text-ink [font-family:var(--font-serif)]">
        {p.title}
      </h2>
      <BarRows rows={p.rows} max={p.max} />
    </Fragment>
  );
}

export default function ChartsComponent({ context }: UiReactComponentProps): ReactElement {
  const title = strProp(context.props, "title", t("chart"));
  const kind = strProp(context.props, "kind", "bar");
  const rows = parseRows(context.props?.rows ?? context.data);
  if (!rows.length) return <p className="m-0 text-small text-muted">{t("no-chart-data-available")}</p>;
  return (
    <section className="ui-charts rounded-[var(--radius-card)] border border-line bg-[var(--surface-card)] p-4">
      <div className="flex flex-col gap-2">
        <ChartBody kind={kind} title={title} rows={rows} max={resolveMax(context.props?.max, rows)} />
      </div>
    </section>
  );
}
