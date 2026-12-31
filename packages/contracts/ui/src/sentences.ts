const ABBREVIATION_RE =
  /(?:^|[\s(["\x27«])(?:e\.g|i\.e|etc|vs|cf|mr|mrs|ms|dr|т\.д|т\.п|т\.е|т\.к|см|стр|рис|др|пр|г|гг|ул|д|в|н\.э)\.$/i;
const BOUNDARY_RE = /([.!?…]+)([»"\x27\u201d\u2019)\]]*)(\s+)/gu;

export interface SentenceRange {
  readonly start: number;
  readonly end: number;
}

function isRealBoundary(candidate: string, punct: string, rest: string): boolean {
  if (!rest.trim()) return false;
  if (ABBREVIATION_RE.test(candidate.trim())) return false;
  return !(punct === "." && /^\d/.test(rest));
}

/** Compute non-empty `[start, end)` sentence ranges in plain text, keeping abbreviations and versions intact. */
export function splitSentenceRanges(text: string): readonly SentenceRange[] {
  if (!text) return [];
  const ranges: SentenceRange[] = [];
  let start = 0;
  for (const match of text.matchAll(BOUNDARY_RE)) {
    const idx = match.index;
    const punct = match[1] ?? "";
    const closing = match[2] ?? "";
    const space = match[3] ?? "";
    const punctEnd = idx + punct.length;
    const end = punctEnd + closing.length;
    if (!isRealBoundary(text.slice(start, punctEnd), punct, text.slice(end + space.length))) continue;
    ranges.push({ start, end: end + space.length });
    start = end + space.length;
  }
  if (start < text.length) ranges.push({ start, end: text.length });
  return ranges;
}

/** Split plain text into non-empty sentence slices, preserving trailing delimiters and keeping abbreviations intact. */
export function splitSentences(text: string): readonly string[] {
  return splitSentenceRanges(text).map(({ start, end }) => text.slice(start, end));
}
