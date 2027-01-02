import {
  record,
  type JsonValue,
  type UiCollectionRowControls,
  type UiComponentContext,
  type UiReactComponentProps,
} from "@madarch/contract-ui";
import type { ReactElement } from "react";
import { t } from "./messages.ts";
import { ChartEmpty, ChartShell, ChartTitle } from "./frame.tsx";
import { BarRows } from "./rows.tsx";
import { SparkFigure } from "./charts-spark.tsx";
import { TreeFigure } from "./charts-tree.tsx";
import { resolveMax, rowsToNodes, strProp } from "./parse.ts";
import type { ChartRow } from "./types.ts";

interface FactRow extends ChartRow {
  readonly href?: string;
}
function factRow(entry: object | undefined): FactRow | undefined {
  const row = record(entry);
  if (!row || typeof row.label !== "string" || typeof row.value !== "number" || !Number.isFinite(row.value)) {
    return undefined;
  }
  const href = row.href;
  return {
    label: row.label,
    value: Math.max(0, row.value),
    ...(typeof href === "string" && href ? { href } : {}),
  };
}
function factRows(raw: object | undefined): readonly FactRow[] {
  const data = record(raw);
  const list = data?.rows ?? data?.items ?? raw;
  return Array.isArray(list)
    ? list.map((entry) => factRow(record(entry))).filter((r): r is FactRow => r !== undefined)
    : [];
}
function displayOf(raw: string | undefined): "bar" | "treemap" | "timeline" {
  return raw === "treemap" || raw === "timeline" ? raw : "bar";
}
function FactVisual({
  context,
  display,
  title,
  rows,
  max,
}: {
  readonly context: UiComponentContext;
  readonly display: "bar" | "treemap" | "timeline";
  readonly title: string;
  readonly rows: readonly FactRow[];
  readonly max: number;
}): ReactElement {
  if (display === "treemap")
    return (
      <TreeFigure context={context} title={title} kind="treemap" nodes={rowsToNodes(rows.filter((r) => r.value > 0))} />
    );
  if (display === "timeline")
    return (
      <SparkFigure context={context} title={title} values={rows.map((row) => row.value)} width={480} height={96} />
    );
  return (
    <>
      <ChartTitle title={title} />
      <div data-dg="" data-chart-palette="categorical">
        <BarRows rows={rows} max={max} categorical />
      </div>
    </>
  );
}
function inputRows(context: UiComponentContext, props: UiComponentContext["props"]): readonly FactRow[] {
  const source = props?.rows ?? props?.items ?? context.data;
  return factRows(Array.isArray(source) ? source : record(source));
}

export function FactChart({ context, props }: UiReactComponentProps): ReactElement {
  const rows = inputRows(context, props);
  const title = strProp(props, "title", strProp(props, "valueTitle", t("chart")));
  const labelTitle = strProp(props, "labelTitle", t("chart"));
  const valueTitle = strProp(props, "valueTitle", title);
  const display = displayOf(strProp(props, "display", "bar"));
  if (rows.length === 0)
    return (
      <ChartShell>
        <ChartEmpty title={title} note={t("no-chart-data-available")} />
      </ChartShell>
    );
  const max = resolveMax(props?.max as JsonValue | undefined, rows);
  const Table = context.component("ui.table");
  const columns = ["label", "value"];
  const tableRows = rows.map((row) => ({
    label: row.label,
    value: String(row.value),
    ...(row.href === undefined ? {} : { href: row.href }),
  }));
  const rowControls = (row: Readonly<Record<string, JsonValue>>): UiCollectionRowControls | undefined => {
    const href = typeof row.href === "string" ? row.href : "";
    return href ? { actions: [{ id: "open", label: t("open-link"), href }] } : undefined;
  };
  return (
    <ChartShell>
      <div className="grid gap-4" data-display={display}>
        <FactVisual context={context} display={display} title={valueTitle} rows={rows} max={max} />
        <Table
          columns={columns}
          columnLabels={{ label: labelTitle, value: valueTitle }}
          rows={tableRows}
          hideRecordCount
          compact
          rowControls={rowControls}
        />
      </div>
    </ChartShell>
  );
}
