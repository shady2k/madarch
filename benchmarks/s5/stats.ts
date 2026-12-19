/**
 * Portable statistics helpers for S5 benchmark series.
 * Quantile definition: nearest-rank on sorted ascending samples (index = clamp(ceil(q * n) - 1, 0, n - 1)).
 */

export function nearestRankQuantile(sorted: readonly number[], q: number): number {
  if (sorted.length === 0) return 0;
  const rank = Math.ceil(q * sorted.length) - 1;
  const index = Math.max(0, Math.min(sorted.length - 1, rank));
  return sorted[index]!;
}

export function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export interface SeriesSummary {
  readonly count: number;
  readonly errors: number;
  readonly timeouts: number;
  readonly elapsedMs: number;
  readonly reqPerSec: number;
  readonly minMs: number;
  readonly meanMs: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly p99Ms: number;
  readonly maxMs: number;
  readonly sqlTotal: number;
  readonly sqlMin: number;
  readonly sqlAvg: number;
  readonly sqlMax: number;
}

export function summarizeSeries(
  latenciesMs: readonly number[],
  sqlCounts: readonly number[],
  elapsedMs: number,
  errors: number,
  timeouts: number,
): SeriesSummary {
  const sorted = [...latenciesMs].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const sqlTotal = sqlCounts.reduce((acc, v) => acc + v, 0);
  const sqlMin = sqlCounts.length === 0 ? 0 : Math.min(...sqlCounts);
  const sqlMax = sqlCounts.length === 0 ? 0 : Math.max(...sqlCounts);
  const completed = sorted.length;
  return {
    count: completed,
    errors,
    timeouts,
    elapsedMs: round3(elapsedMs),
    reqPerSec: elapsedMs > 0 ? round3((completed / elapsedMs) * 1000) : 0,
    minMs: round3(sorted[0] ?? 0),
    meanMs: round3(completed > 0 ? sum / completed : 0),
    p50Ms: round3(nearestRankQuantile(sorted, 0.5)),
    p95Ms: round3(nearestRankQuantile(sorted, 0.95)),
    p99Ms: round3(nearestRankQuantile(sorted, 0.99)),
    maxMs: round3(sorted.at(-1) ?? 0),
    sqlTotal,
    sqlMin,
    sqlAvg: round3(sqlCounts.length > 0 ? sqlTotal / sqlCounts.length : 0),
    sqlMax,
  };
}

export function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return round3(sorted[mid]!);
  return round3((sorted[mid - 1]! + sorted[mid]!) / 2);
}
