export const DAYS = [1, 2, 3, 4, 5, 6, 7] as const;
export const DAY_KEYS: Readonly<Record<number, string>> = {
  1: "weekday-mon",
  2: "weekday-tue",
  3: "weekday-wed",
  4: "weekday-thu",
  5: "weekday-fri",
  6: "weekday-sat",
  7: "weekday-sun",
};
export const PRESETS = [
  { id: "daily", cron: "0 9 * * *", key: "preset-daily" },
  { id: "weekdays", cron: "0 9 * * 1-5", key: "preset-weekdays" },
  { id: "weekly", cron: "0 9 * * 1", key: "preset-weekly" },
  { id: "hourly", cron: "0 * * * *", key: "preset-hourly" },
] as const;
const pad = (n: number) => String(n).padStart(2, "0");
type SimpleCron = { hour: number; minute: number; days: number[] };
export const formatTime = (hour: number, minute: number) => `${pad(hour)}:${pad(minute)}`;
const inDayRange = (value: number) => Number.isInteger(value) && value >= 1 && value <= 7;
function parseDayPart(part: string): number[] | undefined {
  const [startText, endText] = part.split("-");
  const start = Number(startText);
  const end = endText === undefined ? start : Number(endText);
  if (!inDayRange(start) || !inDayRange(end)) return undefined;
  const out: number[] = [];
  for (let day = start; day <= end; day += 1) out.push(day);
  return out;
}
function parseDays(raw: string): number[] | undefined {
  if (raw === "*") return [...DAYS];
  const days: number[] = [];
  for (const part of raw.split(",")) {
    const range = parseDayPart(part);
    if (!range) return undefined;
    days.push(...range);
  }
  return [...new Set(days)].sort((a, b) => a - b);
}
const validPart = (value: string) => /^\d{1,2}$/.test(value);
type CronParts = { readonly minute: string; readonly hour: string; readonly dow: string };
function cronParts(cron: string): CronParts | undefined {
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5 || parts[2] !== "*" || parts[3] !== "*") return undefined;
  return { minute: parts[0] ?? "", hour: parts[1] ?? "", dow: parts[4] ?? "*" };
}
const validClock = (hour: number, minute: number, days: readonly number[]) =>
  days.length > 0 && hour <= 23 && minute <= 59;
export function parseSimple(cron: string): SimpleCron | undefined {
  const parts = cronParts(cron);
  if (!parts || !validPart(parts.minute) || !validPart(parts.hour)) return undefined;
  const days = parseDays(parts.dow);
  const hour = Number(parts.hour);
  const minute = Number(parts.minute);
  if (!days || !validClock(hour, minute, days)) return undefined;
  return { hour, minute, days };
}
function daysCron(days: readonly number[]): string | undefined {
  const sorted = [...new Set(days)].sort((a, b) => a - b);
  if (!sorted.length) return undefined;
  if (sorted.length === 7) return "*";
  const ranges: string[] = [];
  let start = sorted[0] ?? 1;
  let prev = start;
  for (const day of sorted.slice(1)) {
    if (day === prev + 1) {
      prev = day;
      continue;
    }
    ranges.push(start === prev ? String(start) : `${String(start)}-${String(prev)}`);
    start = day;
    prev = day;
  }
  ranges.push(start === prev ? String(start) : `${String(start)}-${String(prev)}`);
  return ranges.join(",");
}
export function buildCron(time: string, days: readonly number[]): string | undefined {
  const [hour, minute] = time.split(":").map(Number);
  if (!Number.isInteger(hour) || !Number.isInteger(minute)) return undefined;
  const dow = daysCron(days);
  if (!dow) return undefined;
  return `${String(minute)} ${String(hour)} * * ${dow}`;
}
