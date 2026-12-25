export interface DateTimeParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
}

export interface DateTimeMonth {
  readonly year: number;
  readonly month: number;
}

interface MonthGrid {
  readonly offset: number;
  readonly days: number;
}

function validDate(value: string): Date {
  const held = value === "" ? new Date() : new Date(value);
  return Number.isNaN(held.getTime()) ? new Date() : held;
}

export function partsOf(value: string): DateTimeParts {
  const at = validDate(value);
  return {
    year: at.getFullYear(),
    month: at.getMonth(),
    day: at.getDate(),
    hour: at.getHours(),
    minute: at.getMinutes(),
    second: at.getSeconds(),
  };
}

export function monthGrid(year: number, month: number): MonthGrid {
  const first = new Date(year, month, 1);
  return { offset: (first.getDay() + 6) % 7, days: new Date(year, month + 1, 0).getDate() };
}

export function weekdays(locale: string): readonly string[] {
  return Array.from({ length: 7 }, (_, index) =>
    new Intl.DateTimeFormat(locale, { weekday: "short" }).format(new Date(2024, 0, 1 + index)),
  );
}

export function shiftMonth(month: DateTimeMonth, delta: number): DateTimeMonth {
  const at = new Date(month.year, month.month + delta, 1);
  return { year: at.getFullYear(), month: at.getMonth() };
}

export function monthTitle(month: DateTimeMonth, locale: string): string {
  return new Intl.DateTimeFormat(locale, { month: "long", year: "numeric" }).format(
    new Date(month.year, month.month, 1),
  );
}

export function dayLabel(year: number, month: number, day: number, locale: string): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: "long" }).format(new Date(year, month, day));
}

export function commitIso(parts: DateTimeParts): string {
  const at = new Date(parts.year, parts.month, parts.day, parts.hour, parts.minute, parts.second);
  return Number.isNaN(at.getTime()) ? "" : at.toISOString();
}

export function parseUnit(text: string, max: number): number | undefined {
  const held = Number(text);
  if (!Number.isInteger(held) || held < 0 || held > max) return undefined;
  return held;
}

export function unitText(value: number): string {
  return String(value).padStart(2, "0");
}
