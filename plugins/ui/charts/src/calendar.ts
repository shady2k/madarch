import type { ChartDay, ChartMatrix } from "./types.ts";

const DAY_MS = 86_400_000;
const MAX_WINDOW_DAYS = 366;
export interface CalendarWindow {
  readonly from: string;
  readonly to: string;
}
function weekdayShort(day: number, language: string): string {
  const date = new Date(Date.UTC(2026, 0, 5 + day));
  return new Intl.DateTimeFormat(language, { weekday: "short", timeZone: "UTC" }).format(date);
}
function shortMonth(month: number, language: string): string {
  const date = new Date(Date.UTC(2026, month, 1));
  const name = new Intl.DateTimeFormat(language, { month: "short", timeZone: "UTC" }).format(date).replace(/\.$/u, "");
  return name.length > 3 ? name.slice(0, 3) : name;
}
interface CalendarRange {
  readonly total: number;
  readonly days: number;
  readonly from: string;
  readonly to: string;
}
export function calendarRange(days: readonly ChartDay[]): CalendarRange {
  const dates = days.map((day) => day.date.slice(0, 10)).sort();
  return {
    total: days.reduce((sum, day) => sum + day.count, 0),
    days: days.length,
    from: dates[0] ?? "",
    to: dates[dates.length - 1] ?? "",
  };
}
function isoDate(text: string): string | undefined {
  const key = text.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) return undefined;
  const date = new Date(`${key}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === key ? key : undefined;
}
export function calendarWindow(from: unknown, to: unknown): CalendarWindow | undefined {
  if (typeof from !== "string" || typeof to !== "string") return undefined;
  const start = isoDate(from);
  const end = isoDate(to);
  if (!start || !end) return undefined;
  const diff = (Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / DAY_MS;
  return diff >= 0 && diff <= MAX_WINDOW_DAYS ? { from: start, to: end } : undefined;
}
function utcDate(text: string): Date | undefined {
  const key = isoDate(text);
  return key === undefined ? undefined : new Date(`${key}T00:00:00Z`);
}
function mondayOf(date: Date): Date {
  const start = new Date(date.getTime());
  start.setUTCDate(start.getUTCDate() - ((start.getUTCDay() + 6) % 7));
  return start;
}
function weekColumn(
  cursor: Date,
  byDate: ReadonlyMap<string, number>,
): { readonly values: readonly number[]; readonly month: number } {
  const values: number[] = [];
  let named: number | undefined;
  for (let row = 0; row < 7; row += 1) {
    const day = new Date(cursor.getTime() + row * DAY_MS);
    const key = day.toISOString().slice(0, 10);
    values.push(byDate.get(key) ?? 0);
    if (named === undefined && byDate.has(key)) named = day.getUTCMonth();
  }
  return { values, month: named ?? cursor.getUTCMonth() };
}
interface Columns {
  readonly cols: string[];
  readonly values: number[][];
}
function buildColumns(start: Date, end: Date, byDate: ReadonlyMap<string, number>, language: string): Columns {
  const values: number[][] = [[], [], [], [], [], [], []];
  const cols: string[] = [];
  let monthOfLast = -1;
  for (let time = start.getTime(); time <= end.getTime(); time += 7 * DAY_MS) {
    const column = weekColumn(new Date(time), byDate);
    column.values.forEach((value, row) => values[row]?.push(value));
    cols.push(column.month === monthOfLast ? "" : shortMonth(column.month, language));
    monthOfLast = column.month;
  }
  return { cols, values };
}
function dateKeyMap(days: readonly ChartDay[]): Map<string, number> {
  return new Map(days.map((day) => [day.date.slice(0, 10), day.count]));
}
export function calendarMatrix(
  days: readonly ChartDay[],
  language = "en",
  window?: CalendarWindow,
): ChartMatrix | undefined {
  if (!window) return undefined;
  const first = utcDate(window.from);
  const last = utcDate(window.to);
  if (!first || !last) return undefined;
  const columns = buildColumns(mondayOf(first), mondayOf(last), dateKeyMap(days), language);
  return {
    rows: [0, 1, 2, 3, 4, 5, 6].map((day) => weekdayShort(day, language)),
    cols: columns.cols,
    values: columns.values,
  };
}
