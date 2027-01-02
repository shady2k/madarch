const graphemes = new Intl.Segmenter();
const generatedSuffix = / \([0-9a-f]{20}\)$/;
const MAX_EXCERPT_GRAPHEMES = 80;
const DANGLING_SUFFIX = /[\s([{«„“"'`,;:\-–—]+$/u;
const TERMINAL_PUNCT = /[.!?…]$/u;

function stripDangling(value: string): string {
  return value.replace(DANGLING_SUFFIX, "");
}

function graphemeLength(value: string): number {
  return [...graphemes.segment(value)].length;
}

function trimToWordBoundary(slice: string, nextChar: string | undefined): string {
  const cutMidWord = nextChar !== undefined && !/\s/u.test(nextChar);
  const lastSpace = cutMidWord ? slice.search(/\s\S*$/u) : -1;
  const bounded = lastSpace > 0 ? slice.slice(0, lastSpace) : slice;
  return stripDangling(bounded) || slice.trimEnd();
}

function formatLegacyStripped(stripped: string): string {
  if (TERMINAL_PUNCT.test(stripped) || graphemeLength(stripped) < MAX_EXCERPT_GRAPHEMES - 1) return stripped;
  const cut = trimToWordBoundary(stripped, "a");
  return `${cut}…`;
}

/** Project a generated key to a readable assertion label without changing its identity. */
export function publicGraphTitle(type: unknown, title: string, text?: unknown): string {
  if (type !== "statement" || !generatedSuffix.test(title)) return title;
  if (typeof text === "string" && text.trim()) return excerpt(text);
  return formatLegacyStripped(title.replace(generatedSuffix, ""));
}

function excerpt(text: string): string {
  const phrase = text.trim().replace(/\s+/g, " ");
  let count = 0;
  let end = phrase.length;
  let truncated = false;
  for (const { index } of graphemes.segment(phrase)) {
    if (count++ !== MAX_EXCERPT_GRAPHEMES) continue;
    end = index;
    truncated = true;
    break;
  }
  if (!truncated) return phrase;
  return `${trimToWordBoundary(phrase.slice(0, end), phrase[end])}…`;
}

/** Keep generated statement names readable and distinct when their excerpts match. */
export function proposedStatementName(text: string, digest: string): string {
  return `${excerpt(text)} (${digest.slice(0, 20)})`;
}
