import type { JsonValue, UiComponentContext, UiReactComponentProps } from "@madarch/contract-ui";
import { localization } from "@madarch/contract-i18n";
import { type ReactElement } from "react";
import { t } from "./messages.ts";
import { ChartEmpty, ChartShell, ChartTitle, ListFallback } from "./frame.tsx";
import { RenderedChart, hasChartRenderer } from "./renderer-view.tsx";
import {
  calendarDaysInWindow,
  calendarMatrix,
  calendarRange,
  calendarWindow,
  calendarWindowExceedsLimit,
  MAX_WINDOW_DAYS,
  type CalendarWindow,
} from "./calendar.ts";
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
function windowOf(props: UiComponentContext["props"]): CalendarWindow | undefined {
  const { from, start, to, end } = props ?? {};
  const lower = from ?? start;
  const upper = to ?? end;
  return calendarWindow(typeof lower === "string" ? lower : undefined, typeof upper === "string" ? upper : undefined);
}
function heatSource(title: string, matrix: ChartMatrix, printValues: boolean, props: UiComponentContext["props"]) {
  return JSON.stringify({ kind: "heatmap", title, matrix, printValues, ...optionalSize(props) });
}
function calendarSource(kind: "calendar" | "activity", title: string, matrix: ChartMatrix) {
  return JSON.stringify({ kind, title, matrix });
}
function calendarMatrixSource(
  context: UiComponentContext,
  title: string,
  days: readonly ChartDay[],
  language: string,
  window: CalendarWindow | undefined,
  activity: boolean,
): string | undefined {
  if (!hasChartRenderer(context) || !window) return undefined;
  const matrix = calendarMatrix(days, language, window);
  return matrix ? calendarSource(activity ? "activity" : "calendar", title, matrix) : undefined;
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
function calendarAttrs(activity: boolean, summary: string) {
  return activity ? { "data-testid": "activity-calendar", role: "img" as const, "aria-label": summary } : {};
}
function CalendarContent({
  context,
  summary,
  source,
  activity,
}: {
  readonly context: UiComponentContext;
  readonly summary: string;
  readonly source: string | undefined;
  readonly activity: boolean;
}): ReactElement {
  return (
    <div {...calendarAttrs(activity, summary)} className="min-w-0">
      {source ? (
        <RenderedChart context={context} source={source} label={summary} />
      ) : (
        <p className="m-0 text-small text-muted">{summary}</p>
      )}
      {activity ? <CalendarLegend /> : null}
    </div>
  );
}
function calendarLimitNote(window: CalendarWindow | undefined): ReactElement | null {
  if (!window || !calendarWindowExceedsLimit(window)) return null;
  return <p className="m-0 text-small text-muted">{t("calendar-window-limit", { limit: MAX_WINDOW_DAYS })}</p>;
}
interface CalendarFigureProps {
  readonly context: UiComponentContext;
  readonly title: string;
  readonly days: readonly ChartDay[];
  readonly activity: boolean;
  readonly window: CalendarWindow | undefined;
}
function CalendarFigure({ context, title, days, activity, window }: CalendarFigureProps): ReactElement {
  const visibleDays = window ? calendarDaysInWindow(days, window) : days;
  const range = calendarRange(visibleDays);
  const limitNote = calendarLimitNote(window);
  if (range.total <= 0) {
    return (
      <ChartShell>
        <ChartEmpty title={title} note={t("no-activity-to-draw")} />
        {limitNote}
      </ChartShell>
    );
  }
  const summary = t("calendar-summary", {
    title,
    total: range.total,
    days: range.days,
    from: range.from,
    to: range.to,
  });
  const source = calendarMatrixSource(
    context,
    title,
    visibleDays,
    localization()?.language() ?? "en",
    window,
    activity,
  );
  return (
    <ChartShell>
      <ChartTitle title={title} />
      {limitNote}
      <CalendarContent context={context} summary={summary} source={source} activity={activity} />
    </ChartShell>
  );
}
export function CalendarChart({ context, props }: UiReactComponentProps): ReactElement {
  const title = strProp(props, "title", t("chart"));
  const days = parseDays((props?.days ?? context.data) as JsonValue | undefined);
  const activity =
    normalizeKind((props?.kind ?? context.props?.kind ?? "calendar") as JsonValue | undefined) === "activity";
  return <CalendarFigure context={context} title={title} days={days} activity={activity} window={windowOf(props)} />;
}
export function HeatmapChart({ context, props }: UiReactComponentProps): ReactElement {
  const title = strProp(props, "title", t("chart"));
  const matrix = parseMatrix((props?.matrix ?? context.data) as JsonValue | undefined);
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
