import type { UiComponentContext, UiReactComponentProps } from "@madarch/contract-ui";
import { localization } from "@madarch/contract-i18n";
import { type ReactElement } from "react";
import { t } from "./messages.ts";
import { ChartEmpty, ChartShell, ChartTitle, ListFallback } from "./frame.tsx";
import { RenderedChart, hasChartRenderer } from "./renderer-view.tsx";
import { calendarMatrix, calendarRange } from "./calendar.ts";
import { normalizeKind, parseDays, parseMatrix, strProp } from "./parse.ts";
import type { ChartDay, ChartMatrix } from "./types.ts";

function optionalSize(props: UiComponentContext["props"]): { readonly width?: number; readonly height?: number } {
  const width = props?.width;
  const height = props?.height;
  return {
    ...(typeof width === "number" && Number.isFinite(width) ? { width } : {}),
    ...(typeof height === "number" && Number.isFinite(height) ? { height } : {}),
  };
}
function heatSource(title: string, matrix: ChartMatrix, printValues: boolean, props: UiComponentContext["props"]) {
  return JSON.stringify({ kind: "heatmap", title, matrix, printValues, ...optionalSize(props) });
}
function calendarSource(kind: "calendar" | "activity", title: string, matrix: ChartMatrix) {
  return JSON.stringify({ kind, title, matrix });
}
const HEAT_CLASSES = [
  "bg-[var(--heat-step-1)]",
  "bg-[var(--heat-step-2)]",
  "bg-[var(--heat-step-3)]",
  "bg-[var(--heat-step-4)]",
] as const;
function CalendarLegend(): ReactElement {
  return (
    <div className="mt-1 flex items-center justify-end gap-1 text-meta text-muted" aria-hidden="true">
      <span>{t("calendar-less")}</span>
      {HEAT_CLASSES.map((color) => (
        <span key={color} className={`inline-block size-3 rounded-[2px] border border-line ${color}`} />
      ))}
      <span>{t("calendar-more")}</span>
    </div>
  );
}
function CalendarFigure({
  context,
  title,
  days,
  activity,
}: {
  readonly context: UiComponentContext;
  readonly title: string;
  readonly days: readonly ChartDay[];
  readonly activity: boolean;
}): ReactElement {
  const language = localization()?.language() ?? "en";
  const matrix = calendarMatrix(days, language);
  if (!matrix)
    return (
      <ChartShell>
        <ChartEmpty title={title} note={t("no-activity-to-draw")} />
      </ChartShell>
    );
  const range = calendarRange(days);
  const summary = t("calendar-summary", {
    title,
    total: range.total,
    days: range.days,
    from: range.from,
    to: range.to,
  });
  const source = calendarSource(activity ? "activity" : "calendar", title, matrix);
  const attrs = activity ? { "data-testid": "activity-calendar", role: "img" as const, "aria-label": summary } : {};
  return (
    <ChartShell>
      <ChartTitle title={title} />
      <div {...attrs} className="min-w-0">
        <RenderedChart context={context} source={source} label={title} />
        {hasChartRenderer(context) ? null : <p className="m-0 text-small text-muted">{summary}</p>}
        {activity ? <CalendarLegend /> : null}
      </div>
    </ChartShell>
  );
}
export function CalendarChart({ context, props }: UiReactComponentProps): ReactElement {
  const title = strProp(props, "title", t("chart"));
  const days = parseDays(props?.days ?? context.data);
  const activity = normalizeKind(props?.kind ?? context.props?.kind ?? "calendar") === "activity";
  return <CalendarFigure context={context} title={title} days={days} activity={activity} />;
}
export function HeatmapChart({ context, props }: UiReactComponentProps): ReactElement {
  const title = strProp(props, "title", t("chart"));
  const matrix = parseMatrix(props?.matrix ?? context.data);
  if (!matrix || !matrix.values.some((row) => row.some((value) => value > 0))) {
    return (
      <ChartShell>
        <ChartEmpty title={title} note={t("no-chart-data-available")} />
      </ChartShell>
    );
  }
  const source = heatSource(title, matrix, props?.printValues === true, props);
  const entries = matrix.rows.map((label, index) => ({
    label,
    value: (matrix.values[index] ?? []).join(", "),
  }));
  return (
    <ChartShell>
      <ChartTitle title={title} />
      <RenderedChart context={context} source={source} label={title} />
      {hasChartRenderer(context) ? null : <ListFallback entries={entries} />}
    </ChartShell>
  );
}
