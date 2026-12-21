const isWs = (ch: string | undefined): boolean => ch !== undefined && /\s/.test(ch);

export function skipComment(css: string, start: number): number {
  const end = css.indexOf("*/", start + 2);
  return end === -1 ? css.length : end + 2;
}

function skipString(css: string, start: number): number {
  const quote = css[start];
  for (let i = start + 1; i < css.length; i += 1) {
    if (css[i] === "\\") i += 1;
    else if (css[i] === quote) return i + 1;
  }
  return css.length;
}

export function advanceTrivia(css: string, idx: number): number {
  const ch = css[idx];
  if (ch === "/" && css[idx + 1] === "*") return skipComment(css, idx);
  return ch === '"' || ch === "'" ? skipString(css, idx) : -1;
}

export function stripLeadingTrivia(css: string, start: number, limit: number): number {
  let idx = start;
  while (idx < limit) {
    if (isWs(css[idx])) idx += 1;
    else if (css[idx] === "/" && css[idx + 1] === "*") idx = skipComment(css, idx);
    else break;
  }
  return idx;
}

function trimEndOne(css: string, start: number, end: number): number {
  if (isWs(css[end - 1])) return end - 1;
  if (css[end - 2] !== "*" || css[end - 1] !== "/") return end;
  const open = css.lastIndexOf("/*", end - 2);
  return open < start ? end : open;
}

export function trimValueRange(css: string, start: number, end: number): { start: number; end: number } {
  let [s, e] = [start, end];
  while (s < e && isWs(css[s])) s += 1;
  while (e > s) {
    const next = trimEndOne(css, s, e);
    if (next === e) break;
    e = next;
  }
  return { start: s, end: e };
}
