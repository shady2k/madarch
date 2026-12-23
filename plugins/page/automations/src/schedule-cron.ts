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
export type SimpleCron = { hour: number; minute: number; days: number[] };
export const formatTime = (hour: number, minute: number) => `${pad(hour)}:${pad(minute)}`;
function parseDays(raw: string): number[] | undefined {
  if (raw === "*") return [...DAYS];
  const days = new Set<number>();
  for (const part of raw.split(",")) {
    const [startText, endText] = part.split("-");
    const start = Number(startText);
    const end = endText === undefined ? start : Number(endText);
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end > 7) return undefined;
    for (let day = start; day <= end; day += 1) days.add(day);
  }
  return [...days].sort((a, b) => a - b);
}
export function parseSimple(cron: string): SimpleCron | undefined {
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5 || parts[2] !== "*" || parts[3] !== "*") return undefined;
  const [minute, hour, , , dow] = parts;
  if (!/^\d{1,2}$/.test(minute ?? "") || !/^\d{1,2}$/.test(hour ?? "")) return undefined;
  const days = parseDays(dow ?? "*");
  if (!days?.length) return undefined;
  const h = Number(hour);
  const m = Number(minute);
  return h <= 23 && m <= 59 ? { hour: h, minute: m, days } : undefined;
}
function daysCron(days: readonly number[]): string {
  const sorted = [...new Set(days)].sort((a, b) => a - b);
  if (!sorted.length || sorted.length === 7) return "*";
  const ranges: string[] = [];
  let start = sorted[0] ?? 1;
  let prev = start;
  for (const day of sorted.slice(1)) {
    if (day === prev + 1) {
      prev = day;
      continue;
    }
    ranges.push(start === prev ? String(start) : `${start}-${prev}`);
    start = day;
    prev = day;
  }
  ranges.push(start === prev ? String(start) : `${start}-${prev}`);
  return ranges.join(",");
}
export function buildCron(time: string, days: readonly number[]): string | undefined {
  const [hour, minute] = time.split(":").map(Number);
  if (!Number.isInteger(hour) || !Number.isInteger(minute)) return undefined;
  return `${minute} ${hour} * * ${daysCron(days)}`;
}
