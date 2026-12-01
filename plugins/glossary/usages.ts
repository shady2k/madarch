/** A graph-held file and this term's own definition ranges, omitted from mentions. */
export interface UsageSource {
  readonly repository: string;
  readonly path: string;
  readonly text: string;
  readonly lineStarts: readonly number[];
  readonly firstLine?: number;
  readonly definitions: readonly { lineStart: number; lineEnd: number }[];
}

/** Strings in Unicode code point order, independent of the machine's locale. */
function compare(left: string, right: string): number {
  if (left === right) return 0;
  for (let at = 0; at < Math.min(left.length, right.length);) {
    const a = left.codePointAt(at)!;
    const b = right.codePointAt(at)!;
    if (a !== b) return a - b;
    at += a > 0xffff ? 2 : 1;
  }
  return left.length - right.length;
}

/** Exact, case-insensitive whole-name mentions, one row per source line. */
interface Usage {
  readonly repository: string;
  readonly path: string;
  readonly lineStart: number;
  readonly lineEnd: number;
  count: number;
}

export function byUsagePlace(left: Usage, right: Usage): number {
  return compare(left.repository, right.repository) || compare(left.path, right.path) || left.lineStart - right.lineStart;
}

export function usageMatcher(term: { name: string; synonyms: readonly string[]; code: readonly string[] }): (source: UsageSource) => Iterable<Usage> {
  // Longer alternatives win, so a synonym containing the term counts as one mention, not two.
  const names = [...new Set([term.name, ...term.synonyms, ...term.code].filter((name) => name !== '' && !name.includes('\n')))]
    .sort((left, right) => right.length - left.length || compare(left, right));
  if (names.length === 0) return () => [];
  const escaped = names.map((name) => name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'));
  const mentions = new RegExp(`(?<![\\p{L}\\p{N}_$])(?:${escaped.join('|')})(?![\\p{L}\\p{N}_$])`, 'giu');
  return function* (source) {
    let line = 0;
    let usage: Usage | undefined;
    for (const match of source.text.matchAll(mentions)) {
      const position = match.index ?? 0;
      while ((source.lineStarts[line + 1] ?? Infinity) <= position) line += 1;
      const lineStart = line + (source.firstLine ?? 1);
      if (source.definitions.some((range) => lineStart >= range.lineStart && lineStart <= range.lineEnd)) continue;
      if (usage?.lineStart === lineStart) {
        usage.count += 1;
      } else {
        if (usage !== undefined) yield usage;
        usage = { repository: source.repository, path: source.path, lineStart, lineEnd: lineStart, count: 1 };
      }
    }
    if (usage !== undefined) yield usage;
  };
}

export function lineStartsOf(text: string): number[] {
  const starts = [0];
  for (let at = text.indexOf('\n'); at !== -1; at = text.indexOf('\n', at + 1)) starts.push(at + 1);
  return starts;
}
