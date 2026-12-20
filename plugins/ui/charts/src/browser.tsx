import { t } from "./messages.ts";
import { Fragment, type ReactElement } from "react";
import { record, type UiReactComponentProps } from "@madarch/contract-ui";
import {
  InlineGroup,
  Metadata,
  Paragraph,
  Progress,
  SectionTitle,
  SegmentedBar,
  Stack,
  Text,
  formatShare,
  type SegmentedBarPalette,
  type SegmentedBarSegment,
} from "@madarch/ui-primitives";

interface ChartRow {
  readonly label: string;
  readonly value: number;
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
    <Stack gap={1}>
      {rows.map((row) => (
        <Stack key={row.label} gap={1}>
          <InlineGroup gap={2} className="items-baseline justify-between">
            <Text className="text-small text-ink">{row.label}</Text>
            <Metadata>{String(row.value)}</Metadata>
          </InlineGroup>
          <Progress value={max > 0 ? Math.round((row.value / max) * 100) : 0} />
        </Stack>
      ))}
    </Stack>
  );
}

const PALETTE: readonly SegmentedBarPalette[] = [1, 2, 3, 4, 5, 6, 7];

function StackedChart({ rows, title }: { readonly rows: readonly ChartRow[]; readonly title: string }): ReactElement {
  const total = rows.reduce((sum, row) => sum + row.value, 0);
  const segments: SegmentedBarSegment[] = rows.map((row, idx) => ({
    key: row.label,
    label: row.label,
    value: row.value,
    formattedValue: formatShare(row.value, total),
    exactValue: String(row.value),
    paletteIndex: PALETTE[idx % PALETTE.length] ?? 1,
  }));
  return <SegmentedBar label={title} total={String(total)} summaryLabel={title} segments={segments} />;
}

const strProp = (props: UiReactComponentProps["context"]["props"], key: string, fb: string): string =>
  typeof props?.[key] === "string" ? props[key] : fb;

export default function ChartsComponent({ context }: UiReactComponentProps): ReactElement {
  const title = strProp(context.props, "title", "Chart");
  const kind = strProp(context.props, "kind", "bar");
  const rows = parseRows(context.props?.rows ?? context.data);
  if (!rows.length) return <Paragraph className="text-small text-muted">{t("no-chart-data-available")}</Paragraph>;
  const max = rows.reduce((top, row) => Math.max(top, row.value), 0);

  return (
    <section className="ui-charts rounded-[var(--radius-card)] border border-line bg-[var(--surface-card)] p-4">
      <Stack gap={2}>
        {kind === "stacked" ? (
          <StackedChart rows={rows} title={title} />
        ) : (
          <Fragment>
            <SectionTitle>{title}</SectionTitle>
            <BarRows rows={rows} max={max} />
          </Fragment>
        )}
      </Stack>
    </section>
  );
}
