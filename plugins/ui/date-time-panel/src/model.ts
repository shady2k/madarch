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

function originalDate(value: string): Date | undefined {
  if (value === "") return undefined;
  const held = new Date(value);
  return Number.isNaN(held.getTime()) ? undefined : held;
}

function validDate(value: string): Date {
  return originalDate(value) ?? new Date();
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

export function shiftMonth(month: DateTimeMonth, delta: number): DateTimeMonth {
  const at = new Date(month.year, month.month + delta, 1);
  return { year: at.getFullYear(), month: at.getMonth() };
}

export function monthTitle(month: DateTimeMonth, locale: string): string {
  return new Intl.DateTimeFormat(locale, { month: "long", year: "numeric" }).format(
    new Date(month.year, month.month, 1),
  );
}

function sameParts(at: Date, parts: DateTimeParts): boolean {
  return (
    at.getFullYear() === parts.year &&
    at.getMonth() === parts.month &&
    at.getDate() === parts.day &&
    at.getHours() === parts.hour &&
    at.getMinutes() === parts.minute &&
    at.getSeconds() === parts.second
  );
}

export function commitIso(parts: DateTimeParts, originalValue = ""): string | undefined {
  const original = originalDate(originalValue);
  if (original !== undefined && sameParts(original, parts)) return original.toISOString();
  const at = new Date(parts.year, parts.month, parts.day, parts.hour, parts.minute, parts.second);
  return Number.isNaN(at.getTime()) || !sameParts(at, parts) ? undefined : at.toISOString();
}

export function parseUnit(text: string, max: number): number | undefined {
  const held = Number(text);
  if (!Number.isInteger(held) || held < 0 || held > max) return undefined;
  return held;
}

export function unitText(value: number): string {
  return String(value).padStart(2, "0");
}
