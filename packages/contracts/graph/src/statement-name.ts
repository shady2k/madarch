const graphemes = new Intl.Segmenter();
const generatedSuffix = / \([0-9a-f]{20}\)$/;
const MAX_EXCERPT_GRAPHEMES = 80;
const DANGLING_SUFFIX = /[\s([{«„“"'`,;:\-–—]+$/u;
const WORD_BREAK_AFTER = /[\s.,;:!?…)\]}>»"'”’]/u;

function stripDangling(value: string): string {
  return value.replace(DANGLING_SUFFIX, "");
}

function rawExcerpt(text: string): { readonly slice: string; readonly end: number; readonly truncated: boolean } {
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
  return { slice: phrase.slice(0, end), end, truncated };
}

function trimToWordBoundary(slice: string, nextChar: string | undefined): string {
  const cutMidWord = nextChar !== undefined && !WORD_BREAK_AFTER.test(nextChar);
  const lastSpace = cutMidWord ? slice.search(/\s\S*$/u) : -1;
  const bounded = lastSpace > 0 ? slice.slice(0, lastSpace) : slice;
  return stripDangling(bounded) || slice.trimEnd();
}

export const hasGeneratedStatementSuffix = (title: string): boolean => generatedSuffix.test(title);

/** Project a generated key to a readable assertion label without changing its identity. */
export function publicGraphTitle(type: unknown, title: string, text?: unknown): string {
  if (type !== "statement" || !generatedSuffix.test(title)) return title;
  if (typeof text === "string" && text.trim()) return excerpt(text);
  return title.replace(generatedSuffix, "");
}

function excerpt(text: string): string {
  const phrase = text.trim().replace(/\s+/g, " ");
  const { slice, end, truncated } = rawExcerpt(phrase);
  if (!truncated) return phrase;
  return `${trimToWordBoundary(slice, phrase[end])}…`;
}

/** Keep generated statement names stable and distinct when their raw excerpts match. */
export function proposedStatementName(text: string, digest: string): string {
  return `${rawExcerpt(text).slice.trimEnd()} (${digest.slice(0, 20)})`;
}
