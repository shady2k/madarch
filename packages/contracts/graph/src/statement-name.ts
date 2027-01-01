const graphemes = new Intl.Segmenter();

/** Keep generated statement names readable and distinct when their excerpts match. */
export function proposedStatementName(text: string, digest: string): string {
  const phrase = text.trim().replace(/\s+/g, " ");
  let count = 0;
  let end = phrase.length;
  for (const { index } of graphemes.segment(phrase)) {
    if (count++ !== 80) continue;
    end = index;
    break;
  }
  return `${phrase.slice(0, end).trimEnd()} (${digest.slice(0, 20)})`;
}
