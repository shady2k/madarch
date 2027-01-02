const graphemes = new Intl.Segmenter();
const generatedSuffix = / \([0-9a-f]{20}\)$/;

/** Project a generated key to a readable assertion label without changing its identity. */
export function publicGraphTitle(type: unknown, title: string, text?: unknown): string {
  if (type !== "statement" || !generatedSuffix.test(title)) return title;
  return (typeof text === "string" && excerpt(text)) || title.replace(generatedSuffix, "");
}

function excerpt(text: string): string {
  const phrase = text.trim().replace(/\s+/g, " ");
  let count = 0;
  let end = phrase.length;
  for (const { index } of graphemes.segment(phrase)) {
    if (count++ !== 80) continue;
    end = index;
    break;
  }
  return phrase.slice(0, end).trimEnd();
}

/** Keep generated statement names readable and distinct when their excerpts match. */
export function proposedStatementName(text: string, digest: string): string {
  return `${excerpt(text)} (${digest.slice(0, 20)})`;
}
